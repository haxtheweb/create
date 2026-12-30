// Says where a scan is while it runs. It writes to stderr only, so the result on stdout (or in --out) is never mixed
// with it. On a terminal one line is redrawn in place, with a line left behind per finished site; anywhere else (a
// log, CI, an agent) only the finished sites are written.
import { t } from "../i18n.js";

/** 75 -> "1m 15s", 3700 -> "1h 1m" */
export function duration(seconds) {
  const s = Math.max(0, Math.round(seconds));
  if (s < 60) return `${s}s`;
  const m = Math.floor(s / 60);
  if (m < 60) return `${m}m ${s % 60}s`;
  return `${Math.floor(m / 60)}h ${m % 60}m`;
}

/**
 * `sites` is how many there are to scan. `out` and `now` are seams for tests.
 * begin(url) starts a site, step({ read, of, pause }) reports its pages, end(line) finishes it.
 */
export function progress(
  sites,
  { out = process.stderr, now = () => Date.now() } = {},
) {
  const started = now();
  let done = 0;
  let url = "";
  let pages = null;
  let timer = null;
  const clear = () => out.isTTY && out.write("\r\x1b[2K");
  const draw = () => {
    if (!out.isTTY) return;
    const elapsed = (now() - started) / 1000;
    const parts = [
      ...(sites > 1 ? [`[${done + 1}/${sites}]`] : []),
      url,
      pages ? t("blueprintProgressPages", pages) : t("blueprintProgressStart"),
      // a site that asks for a long pause looks stuck when nobody says why
      ...(pages && pages.pause >= 2000
        ? [t("blueprintProgressPause", { seconds: pages.pause / 1000 })]
        : []),
      duration(elapsed),
      // the first few sites say too little about the rest
      ...(done >= 3
        ? [
            t("blueprintProgressLeft", {
              time: duration((elapsed / done) * (sites - done)),
            }),
          ]
        : []),
    ];
    const line = parts.join("  ");
    // a line that wraps cannot be redrawn in place
    const width = (out.columns || 80) - 1;
    clear();
    out.write(line.length > width ? `${line.slice(0, width - 3)}...` : line);
  };
  return {
    begin(address) {
      url = address;
      pages = null;
      draw();
      // the clock keeps moving while one slow page is waited for
      if (out.isTTY && !timer) timer = setInterval(draw, 1000).unref();
    },
    step(state) {
      pages = state;
      draw();
    },
    end(line) {
      done++;
      clear();
      if (line) out.write(`[${done}/${sites}] ${line}\n`);
    },
    stop() {
      if (timer) clearInterval(timer);
      timer = null;
      clear();
    },
  };
}
