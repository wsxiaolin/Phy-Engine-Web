// 物理实验室社区客户端（浏览器侧）。经 Vite 代理 /community-api 匿名访问社区 API，
// 读取实验列表与完整存档（StatusSave），供前端加载预览。协议见 plweb-skill。

import { isPortalEmbedded, requestPortalAPI } from "./embed-bridge.js";

const BASE = "/community-api";
let _auth = null; // { token, authCode }

async function post(path, body) {
  if (isPortalEmbedded()) return requestPortalAPI(path, body);
  const headers = { "Content-Type": "application/json", "x-API-Version": "2502" };
  if (_auth?.token) headers["x-API-Token"] = _auth.token;
  if (_auth?.authCode) headers["x-API-AuthCode"] = _auth.authCode;
  const res = await fetch(BASE + path, {
    method: "POST",
    headers,
    body: JSON.stringify(body),
  });
  const token = res.headers.get("x-api-token");
  const authCode = res.headers.get("x-api-authcode");
  if (_auth) {
    if (token) _auth.token = token;
    if (authCode) _auth.authCode = authCode;
  }
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const json = await res.json();
  if (json.Status !== 200) throw new Error(json.Message || `Status ${json.Status}`);
  return json;
}

// 匿名鉴权（Login/Password 为空即游客会话）
async function ensureAuth() {
  if (isPortalEmbedded() || _auth) return;
  const headers = { "Content-Type": "application/json", "x-API-Version": "2502" };
  const res = await fetch(BASE + "/Users/Authenticate", {
    method: "POST",
    headers,
    body: JSON.stringify({
      Login: null,
      Password: null,
      Version: 2411,
      Device: { Identifier: "0d1a760b44023875d2123f2cfcb56dad", Language: "Chinese" },
    }),
  });
  if (!res.ok) throw new Error(`鉴权失败 HTTP ${res.status}`);
  const json = await res.json();
  if (json.Status !== 200) throw new Error(json.Message || "鉴权失败");
  _auth = {
    token: res.headers.get("x-api-token") || json.Token || null,
    authCode: res.headers.get("x-api-authcode") || json.AuthCode || null,
  };
}

function unwrap(data) {
  if (!data) return [];
  return data.$values || data;
}

// 按分类查询实验列表。category: "Experiment" | "Discussion"
export async function queryExperiments({ category = "Experiment", take = 18, sort = 0, from = null } = {}) {
  await ensureAuth();
  const json = await post("/Contents/QueryExperiments", {
    Query: {
      Category: category,
      Languages: [],
      ExcludeLanguages: [],
      Tags: null,
      ExcludeTags: null,
      ModelTags: null,
      ModelID: null,
      ParentID: null,
      UserID: null,
      Special: null,
      From: from,
      Skip: 0,
      Take: take,
      Days: 0,
      Sort: sort,
      ShowAnnouncement: false,
    },
  });
  return unwrap(json.Data);
}

// 用摘要里的 ContentID（保存 ID）取完整实验存档
export async function getExperiment(contentId) {
  await ensureAuth();
  const json = await post("/Contents/GetExperiment", { ContentID: contentId });
  const e = json.Data;
  if (!e) throw new Error("实验为空或不存在");
  let status = e.StatusSave;
  if (typeof status === "string") {
    try {
      status = JSON.parse(status);
    } catch {
      status = null;
    }
  }
  if (!status || !Array.isArray(status.Elements)) {
    throw new Error("该作品不是电路实验或存档不可读");
  }
  if (Number(e.Type) !== 0) {
    throw new Error("该作品不是电路实验（类型 " + e.Type + "）");
  }
  return { meta: e, status };
}

// 把 GetExperiment 的结果拼成本项目 loadJson/applyDoc 能吃的 .plsave 信封
export function toLocalDoc({ meta, status }) {
  return {
    Type: meta.Type ?? 0,
    Experiment: {
      ID: meta.ID ?? null,
      Type: meta.Type ?? 0,
      Components: status.Elements.length,
      Subject: meta.Subject ?? null,
      StatusSave: JSON.stringify(status),
      CameraSave: typeof meta.CameraSave === "string" ? meta.CameraSave : JSON.stringify(meta.CameraSave || {}),
      Version: meta.Version ?? 2404,
      CreationDate: meta.CreationDate ?? Date.now(),
      Paused: false,
      Summary: meta.Summary ?? null,
      Plots: meta.Plots ?? null,
    },
    Summary: meta.Summary ?? null,
    CreationDate: meta.CreationDate ?? 0,
    Speed: 1,
    SpeedMinimum: 0.0002,
    SpeedMaximum: 2,
    SpeedReal: 0,
    Paused: false,
    Version: 0,
    CameraSnapshot: null,
    Plots: [],
    Widgets: [],
    WidgetGroups: [],
    Bookmarks: {},
    Interfaces: { "Play-Expanded": false, "Chart-Expanded": false },
  };
}
