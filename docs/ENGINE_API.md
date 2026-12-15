# Phy-Engine 与 Unity 存档适配参考

> 本文记录对 C++ Phy-Engine C API、`pe_sim.h`/`physicslab.h` 及 Physics-Lab 2.0 存档契约的整理。它描述仓库当前集成方式的技术假设，不是对所有上游版本永久有效的 ABI 保证。
>
> 前端实际启用的 ModelID 以 [`web/src/catalog.js`](../web/src/catalog.js) 中的 `SUPPORTED` 集合为准；打包时实际使用的引擎以 `build/wasm/` 为准。修改 WASM、元件支持集或 adapter 后，应对照引擎源码和验证脚本复核本文。最后核对日期：2026-12-13。

## 1. WASM 导出面

`tools/build_wasm.sh` parses `src/dll_main.cpp` and exports the C API symbols found in that checkout. The export set therefore follows the engine revision used for the build; do not rely on an old fixed symbol count. The API families are:

- `pl_experiment_*`（实验管理）：create / destroy / load_from_string / load_from_file /
  save / dump / merge / add_circuit_element / connect / clear_wires / auto_layout /
  set_element_position / set_element_property_number / set_element_label / set_camera /
  set_element_xyz / set_xyz_precision
- `pl_pe_circuit_*`（仿真桥）：build / destroy / set_analyze_type / set_tr / set_ac_omega /
  analyze / digital_clk / sample_u8 / sample_layout / sample_digital_state_u8 /
  sync_inputs_from_pl / write_back_to_pl / write_back_to_pl_ex /
  set_model_digital / set_model_double_by_name / set_temperature / set_tnom
- `create_circuit* / circuit_* / analyze_circuit`（底层 netlist 直连，一般不用）
- `verilog_runtime_*`（Verilog 综合，芯片用）
- `phy_engine_last_error / clear_error / string_free`（错误通道：所有失败从这里拿信息）

**调用协议**：字符串入参为 UTF-8 指针；返回 `char*` 的（如 dump）必须用
`phy_engine_string_free` 释放。句柄类型都是 `void*`（js 侧存 number）。

## 2. `.plsave` 加载与保存格式

前端当前生成 Unity 2.0 circuit envelope。实验数据存于 `Experiment`；`StatusSave` 和 `CameraSave` 是 JSON 字符串：

```jsonc
{
  "Type": 0,
  "Experiment": {
    "ID": null,
    "Type": 0,
    "Components": 1,
    "Subject": null,
    "StatusSave": "<JSON-encoded StatusSave object>",
    "CameraSave": "<JSON-encoded CameraSave object>",
    "Version": 2404
  },
  "Summary": { "Type": 0, "Tags": ["Type-0"], "...": "other envelope metadata" },
  "Speed": 1,
  "SpeedMinimum": 0.0002,
  "SpeedMaximum": 2
}
```

`StatusSave` 内容的关键字段：

```jsonc
{
  "SimulationSpeed": 1,
  "Elements": [{
    "ModelID": "Resistor", "Identifier": "...", "Position": "x,y,z",
    "Rotation": "0,0,0", "Properties": { "电阻": 100 },
    "Statistics": {}, "IsBroken": false, "IsLocked": false
  }],
  "Wires": [{
    "Source": "...", "SourcePin": 0,
    "Target": "...", "TargetPin": 1, "ColorName": "蓝色导线"
  }]
}
```

- `Experiment.StatusSave` 与 `Experiment.CameraSave` 可在上游 API 表现为 JSON 字符串；当前 `web/src/state.js` 写出字符串，读取代码也接受兼容格式。
- 存档位置采用 Unity 的网格坐标字符串。网格单位为 `x=0.16 m, y=0.08 m, z=0.1 m`；渲染世界坐标由前端转换。
- 导线颜色名称使用黑、蓝、红、绿、黄五种 Unity 名称，缺省为蓝色。
- 这份示例只列出本前端关心的字段，不代表 envelope 中只有这些键。保留未知的社区/版本元数据，以免破坏往返兼容。

## 3. 仿真流程（pl_pe_circuit_*）

```
exp = pl_experiment_load_from_string(sav)      // 或 create + add_element + connect
cir = pl_pe_circuit_build(exp)                 // 拓扑→引擎 netlist（含宏展开）
pl_pe_circuit_set_analyze_type(cir, 0|1|2|4)   // OP/DC/AC/TR（phy_engine_analyze_type）
pl_pe_circuit_set_tr(cir, dt, t_stop)          // 瞬态参数
pl_pe_circuit_analyze(cir)                     // 求解（同步）
pl_pe_circuit_sync_inputs_from_pl(cir, exp)    // Logic Input 状态同步（读"开关"属性）
pl_pe_circuit_digital_clk(cir)                 // 数字时钟步进（每帧调）
pl_pe_circuit_write_back_to_pl(cir, exp)       // 结果写回实验 JSON（见下）
s = pl_experiment_dump(exp)                    // 前端读 Statistics 驱动 UI
```

写回内容（write_back_to_pl_ec）：
- 一般元件：`Statistics.电压` / `Statistics.电流` / `Statistics.功率`（=U×I）
- Logic Output：`Properties.状态` = map_logic_output_state（高电平/低电平/X/Z）
- 元件属性读取：电阻 `"电阻"`、电容/电感同名、电池 `"电压"`、变压器变比 `"输入电压"/"输出电压"`

## 4. ModelID ↔ 引擎支持矩阵（pe_sim.h 权威）

### 4.1 模拟（1:1）
| ModelID | 引擎元件 | 属性 |
|---|---|---|
| Ground Component | 地（code 0 占位） | - |
| Resistor | RESISTOR | 电阻 |
| Basic Capacitor | CAPACITOR | 电容 |
| Basic Inductor | INDUCTOR | 电感 |
| Battery Source | VDC | 电压 |
| Simple/Push/Air Switch | SWITCH_SPST | 开关(0/1) |
| Transformer | TRANSFORMER | 输入电压/输出电压 |
| Mutual Inductor | COUPLED_INDUCTORS | 3 属性 |
| Rectifier | FULL_BRIDGE_RECTIFIER | - |

### 4.2 数字（1:1，PL pin 序 = 引擎 pin 序）
| ModelID | 引擎 | pins |
|---|---|---|
| Logic Input | DIGITAL_INPUT | [q]（状态属性"开关" 0/1） |
| Logic Output | DIGITAL_OUTPUT | [i]（写回"状态"） |
| Or/And/Nand/Nor/Xor/Xnor/Imp/Nimp Gate | 对应 | [ia,ib,o] |
| Yes/No Gate | YES/NOT | [i,o] |
| Schmitt Trigger | DIGITAL_SCHMITT_TRIGGER | [i,o] |
| Comparator | COMPARATOR(19) | [A,B,o]（属性 Ll,Hl） |
| JK Flipflop | DIGITAL_JKFF | [j,k,clk,q] |
| T Flipflop | DIGITAL_TFF | [t,clk,q] |
| Real-T Flipflop | DIGITAL_T_BAR_FF | [t_bar,clk,q] |
| Multiplier | DIGITAL_MUL2 | [a0,a1,b0,b1,p0,p1,p2,p3] |

### 4.3 宏展开（PL pin 序 ≠ 引擎序，pe_sim 有特判映射）
| ModelID | PL pins（前端必须按此序生成） |
|---|---|
| D Flipflop | 0=Q, 1=~Q（可选，未连自动加反相器）, 2=D, 3=CLK |
| Half Adder | 0=S, 1=C, 2=B, 3=A |
| Full Adder | 0=S, 1=Cout, 2=B, 3=Cin, 4=A |
| Half Subtractor | 0=D, 1=Bout, 2=B, 3=A |
| Full Subtractor | 0=D, 1=Bout, 2=B, 3=Bin, 4=A |
| Counter | 0..3=q3..q0, 4=clk, 5=en（未连时 en 自动接 1） |
| Random Generator | 0..3=q3..q0, 4=clk, 5=reset_n（未连时自动接 1） |

### 4.4 当前不直接启用的模型

前端支持列表以 `web/src/catalog.js` 的 `SUPPORTED` 为准。Catalog 中存在一个元件只说明它可显示或放置，不代表当前 WASM adapter 能正确模拟它。

当前没有列入 `SUPPORTED` 的多脚器件，不应仅因 C++ 引擎存在单一 primitive 或 ModelID alias 就直接启用。它们可能需要按 Unity prefab 的真实 pin 数和顺序增加 pin map 或宏展开。启用前应至少验证 `load → build → analyze → write_back`，并核对每个 pin 的连接映射。

8bit Input / 8bit Display 已由上游 `pe_sim` adapter 接入：Input 的 `十进制` 属性 clamp 到 0..255，经 `sync_inputs_from_pl_ec` 写入八条 `b7..b0` 输出；Display 按相同 pin 顺序读取数字输入，在 `Statistics.0..7` 写入各 bit、在 `Statistics.十进制` 写入 0..255。Frontend 在取得并提交通过真实 WASM smoke 的同步运行时后列入 `SUPPORTED`。555 Timer、传感器、多端开关、运放、Tapped Transformer/Tesla Coil 等型号仍需各自的 adapter 工作。

### 4.5 当前启用的两端 alias 元件

以下 ModelID 在前端支持集中，并由 Phy-Engine alias 到基础器件。对应运行版本和属性语义仍应从 `build/wasm` 的上游源码复核。

| ModelID | 引擎原语 | 当前前端属性来源 |
|---|---|---|
| Basic Diode / Light-Emitting Diode / Dual Light-Emitting Diode / Photodiode | `PN_JUNCTION` | prefab/API 默认值；前端传递属性 |
| Buzzer / Electric Bell / Electric Fan / Musical Box | `INDUCTOR` | `电感` |
| Incandescent Lamp / Fuse Component / Photoresistor / Resistance Box / Simple Instrument | `RESISTOR` | `电阻` |
| Current Source | `IDC` | `电流` |

这些 alias 仅适用于实际引脚数、极性和属性映射已由 adapter 处理的两端器件。不能把多脚元件按其 alias 原语的两脚直接接入。

### 4.6 增加引擎映射后的验证原则

`Transistor`、`N-MOSFET`、`P-MOSFET` 通过 3-pin 直连映射启用；默认器件参数位于
`web/src/state.js`，并由 `tools/smoke_test.mjs` 实测 build/analyze。以下元件暂不启用，因为
Physics-Lab 端子布局与当前引擎原语不匹配，简单直连会产生错误电路：传感器
（3-pin 到 2-pin 电源）、Operational Amplifier（3-pin 到 4-pin）、Relay Component
（5-pin 到 4-pin）、Tapped Transformer（5-pin 到 3-pin）、Tesla Coil（2-pin 到
4-pin）、Solenoid（4-pin 到 2-pin）、Resistance Law（8-pin 到 2-pin）和 Color LED
（4-pin 到 2-pin）。波形源虽是 2-pin 映射，但当前 Web 仿真固定使用 OP 模式，未接入
瞬态/AC 仿真控制，故也不视为可用。555 Timer 仍需要宏展开或 Verilog 模块。

一次性两端器件映射到单一原语，不代表具有相同物理行为。应核对属性、单位、默认值、极性、引脚数量、故障状态和 Unity `BuildElements()` 中的内部子网络。多脚元件必须显式描述 PL pin 到引擎 pin 的映射；顺序不一致时加 adapter 映射，不要用字符串别名掩盖拓扑差异。

对新增支持的每个 ModelID：

1. 从当前 `build/wasm/` 对应的 Phy-Engine 版本确认 primitive 与属性语义。
2. 从 Unity prefab/C# 确认 pin 数、pin 顺序和属性键。
3. 运行模型级加载/构建/分析/写回检查，并检查结果统计。
4. 更新 `catalog.js` 支持集、测试夹具和本文的映射表。

### 4.7 前端展开的电表

Simple Ammeter、Simple Voltmeter、Multimeter、Galvanometer、Microammeter、Electricity Meter 由 `web/src/meters.js` 展开成电阻子网络。它们不是 C++ 引擎中的原生 meter 模型。修改展开方式时需同时核对 Unity 对应组件的 `BuildElements()` 与量程/读数计算。

## 5. 芯片 pin 视觉布局公式（Unity ChipComponent.OnPoolCreating）

芯片类（Pins 数组为空的 13 种）运行时生成 pin：

```
outputs: i ∈ [0, Outputs)   x=-0.065, y=0.02, z=lerp(-0.07,+0.07, i/(Outputs-1))   旋转(0,90,0)
inputs : i ∈ [Outputs, N)   x=+0.065, y=0.02, z=lerp(-0.07,+0.07, (i-Outputs)/(Inputs-1)) 旋转(0,90,0)
```
- **Outputs 在左、Inputs 在右**（门电路 prefab 相反：字面 pin 输入左/输出右，已提取）
- pin 文本：输出右侧对齐、输入左侧对齐，pin 名用 PL 约定名（见 4.3 表）
- 单输入/单输出时 Ratio=0.5

## 6. 数字 4 值逻辑

`PHY_ENGINE_D_L/H/X/Z`（0..3）。sample_digital_state_u8 每脚 1 字节。
前端显示：H→高电平绿、L→低电平灰、X/Z→警示色（Unity LevelDisplay 同语义）。

## 7. 坐标系与资产约定（前端渲染用）

- 引擎/Unity：LH，Y 上。three.js：RH，Y 上。统一 MIRROR_X 换轴
  （顶点 (−x,y,z)、四元数 (x,−y,−z,w)、翻转绕序）——GLB 已做好
- FBX 单位 cm（UnitScaleFactor=1）→ ×0.01 成米——GLB 已做好
- pin 端点按 Unity prefab 的 `Pins` 数组顺序提取。显式 `WirePosition` 存在时取其变换原点，否则按 `CircuitComponent.OnPoolCreating` 对 `BoxCollider.center` 调用完整链 `TransformPoint`，最后 mirror-X。提取器与 `tools/fix_pins.py` 共用此计算。
- 桌面网格（element_xyz）：x 0.16 / y 0.08 / z 0.1 米每格
