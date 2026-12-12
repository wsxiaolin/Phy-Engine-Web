export class StatisticsChart {
  constructor() {
    this.panel = document.getElementById("chart-panel");
    this.line = document.getElementById("chart-line");
    document.getElementById("chart-close").onclick = () => this.close();
    this.samples = [];
  }

  open(element, key, unit) {
    this.element = element;
    this.key = key;
    this.unit = unit;
    this.samples = [];
    this.elapsed = 0;
    this.lastSample = -Infinity;
    const title = `输出${key}`;
    document.getElementById("chart-title").textContent = `${title}-时间`;
    document.getElementById("chart-axis").textContent = title;
    document.getElementById("chart-legend").textContent = element.label;
    this.panel.classList.remove("hidden");
    document.body.classList.add("chart-open");
    this.update(performance.now(), 0, true);
  }

  close() {
    this.element = null;
    this.panel.classList.add("hidden");
    document.body.classList.remove("chart-open");
  }

  update(now, dt, running) {
    if (!this.element) return;
    if (running) this.elapsed += dt;
    if (now - this.lastSample < 100 || (!running && this.samples.length)) return;
    this.lastSample = now;
    const value = Number(this.element.statistics?.[this.key]) || 0;
    this.samples.push({ time: this.elapsed, value });
    if (this.samples.length > 200) this.samples.shift();
    const values = this.samples.map((sample) => sample.value);
    const min = Math.min(0, ...values);
    const max = Math.max(1, ...values);
    const end = Math.max(1, this.elapsed);
    const start = Math.max(0, end - 20);
    const points = this.samples.filter((sample) => sample.time >= start).map((sample, i) => {
      const x = ((sample.time - start) / (end - start)) * 640;
      const y = 159 - ((sample.value - min) / (max - min)) * 158;
      return `${i ? "L" : "M"}${x.toFixed(1)},${y.toFixed(1)}`;
    });
    this.line.setAttribute("d", points.join(" "));
    document.getElementById("chart-max").textContent = `${Number(max.toPrecision(3))}${this.unit}`;
    document.getElementById("chart-min").textContent = `${Number(min.toPrecision(3))}${this.unit}`;
    document.getElementById("chart-start").textContent = `${start.toFixed(1)}s`;
    document.getElementById("chart-end").textContent = `${end.toFixed(1)}s`;
  }
}
