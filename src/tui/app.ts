// The control center: connects the sessions to the screen and the keyboard.
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { emitKeypressEvents, type Key } from "node:readline";
import { Sessions, suggestedMessage, type Choice, type Session, type SessionsOptions } from "../orchestrator/sessions.ts";
import { ignoreTern } from "../orchestrator/worktree.ts";
import { configPath, findProvider } from "../providers.ts";
import { runsHome } from "../report.ts";
import { alive } from "../snapshot.ts";
import { Screen } from "./screen.ts";
import { THEMES, type ThemeId } from "./themes.ts";
import { keysFor, view, type SessionView, type View } from "./view.ts";

export type AppOptions = Omit<SessionsOptions, "home" | "runsHome" | "onChange"> & {
  choice: Choice; // the model for new sessions
  pick: (spec: string) => Choice; // "@spec task"; throws when there is no such provider or key
  theme?: string;
  saveTheme: (id: ThemeId) => void;
  input?: NodeJS.ReadStream;
  output?: NodeJS.WriteStream;
};

/** One control center per repo: two would run the same sessions twice. Returns the unlock function. */
export function lock(root: string): () => void {
  const file = join(root, ".tern", "lock");
  let pid = 0;
  try {
    pid = Number(readFileSync(file, "utf8"));
  } catch {}
  if (pid && pid !== process.pid && alive(pid)) throw new Error(`Tern is already open for this repo (process ${pid}).`);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, String(process.pid));
  return () => rmSync(file, { force: true });
}

export const modelName = (c: Choice) => `${c.model.split("/").at(-1)} on ${findProvider(c.provider ?? "")?.name.split(" (")[0] ?? new URL(c.baseUrl).host}`;

export async function controlCenter(o: AppOptions): Promise<void> {
  const input = o.input ?? process.stdin;
  const output = o.output ?? process.stdout;
  await ignoreTern(o.root);
  const unlock = lock(o.root);
  let dirty = true;
  const sessions = new Sessions({ ...o, home: join(dirname(configPath()), "sessions"), runsHome: runsHome(), onChange: () => (dirty = true) });
  const ids = Object.keys(THEMES) as ThemeId[];
  let theme: ThemeId = ids.find((id) => id === o.theme) ?? "glass";
  const screen = new Screen(output, THEMES[theme]);

  let selected = sessions.list[0]?.id ?? "";
  let typing: { to?: Session; accept?: Session; text: string } | undefined = sessions.list.length ? undefined : { text: "" };
  let message: string | undefined;
  let diff: string[] | undefined;
  let scroll = 0;
  let sure = ""; // the session whose discard was asked for once
  let pasting = false;
  let tick = 0;

  const show = (s: Session): SessionView => ({ ...s, model: modelName(s.choice), branch: s.worktree?.branch, seconds: sessions.seconds(s) });
  const draw = () => {
    const local = sessions.list.some((s) => sessions.isLocal(s)) ? [sessions.gpuBusy ? "GPU busy" : "GPU free"] : [];
    const label = typing?.accept ? "accept as one commit:" : typing?.to ? `reply to "${typing.to.title.slice(0, 30)}":` : `new task for ${modelName(o.choice)}:`;
    const v: View = { sessions: sessions.list.map(show), selected, limits: [...sessions.limits.values(), ...local], input: typing && { label, text: typing.text.replaceAll("\n", " ") }, message, diff, scroll, tick };
    screen.draw(view(v, Math.max(40, output.columns), Math.max(10, output.rows), screen.theme));
    dirty = false;
  };

  const tell = (e: unknown) => ((message = (e as Error).message.replace(/\s+/g, " ")), (dirty = true));

  async function send() {
    const { to, accept, text } = typing!;
    if (!text.trim()) return;
    if (accept) {
      typing = undefined;
      message = "Accepting…";
      draw();
      await sessions.accept(accept, text.trim());
      message = "Accepted: one new commit on your branch.";
      dirty = true;
      return;
    }
    if (to) sessions.resume(to, text.trim());
    else {
      const [, spec, rest] = /^\s*@(\S+)\s+([\s\S]+)$/.exec(text) ?? [];
      selected = sessions.start(rest ?? text, spec ? o.pick(spec) : o.choice).id;
    }
    typing = undefined;
    scroll = 0;
  }

  async function press(key: string) {
    const s = sessions.list.find((x) => x.id === selected);
    if (key === "n") typing = { text: "" };
    if (key === "c") {
      theme = ids[(ids.indexOf(theme) + 1) % ids.length];
      screen.theme = THEMES[theme];
      screen.reset();
      o.saveTheme(theme);
      message = `Colours: ${screen.theme.name}`;
    }
    if (!s || !keysFor(show(s)).some(([k]) => k === key)) return; // only what the bottom row offers
    if (s.ask) {
      if (key === "y" || key === "x") s.ask.answer(key === "y");
      return;
    }
    if (key === "p") await (s.state === "running" || s.state === "queued" ? sessions.pause(s) : sessions.resume(s));
    if (key === "r") typing = { to: s, text: "" };
    if (key === "d") (diff = (await sessions.diff(s)).split("\n")), (scroll = 0);
    if (key === "a") typing = { accept: s, text: suggestedMessage(s) };
    if (key === "x") {
      if (sure !== s.id && s.worktree) return (sure = s.id), (message = "Press x again to discard this session and its changes.");
      const next = sessions.list[sessions.list.indexOf(s) + 1] ?? sessions.list[sessions.list.indexOf(s) - 1];
      const patch = await sessions.discard(s);
      selected = next?.id ?? "";
      message = patch ? `Discarded. Its changes are saved in ${patch}` : "Removed.";
    }
  }

  process.on("exit", () => screen.stop()); // also after a crash
  await new Promise<void>((quit) => {
    const onKey = (text: string | undefined, key: Key) => {
      dirty = true;
      const armed = sure;
      sure = message = "" as string;
      if (key.ctrl && key.name === "c") return quit();
      // Pasted text is never a command, and a line break in it does not send the task.
      if (key.name === "paste-start" || key.name === "paste-end") return void (pasting = key.name === "paste-start");
      if (pasting) return void (typing && (typing.text += key.name === "return" || key.name === "enter" ? "\n" : (text ?? "")));
      if (typing) {
        if (key.name === "escape") typing = undefined;
        else if (key.name === "return" || key.name === "enter") send().catch(tell);
        else if (key.name === "backspace") typing.text = [...typing.text].slice(0, -1).join("");
        else if (key.ctrl && key.name === "u") typing.text = "";
        else if (text && !key.ctrl && !key.meta && text >= " ") typing.text += text;
        return;
      }
      const page = Math.max(5, output.rows - 10);
      const step = key.name === "up" ? -1 : key.name === "down" ? 1 : 0;
      if (diff) {
        const by = step || (key.name === "pagedown" ? page : key.name === "pageup" ? -page : 0);
        scroll = Math.max(0, Math.min(diff.length - 1, scroll + by));
        if (key.name === "d" || key.name === "escape") (diff = undefined), (scroll = 0);
        return;
      }
      if (key.name === "pageup") scroll += page;
      if (key.name === "pagedown") scroll = Math.max(0, scroll - page);
      if (step) {
        const order = sessions.ordered().map((s) => s.id);
        selected = order[Math.max(0, Math.min(order.length - 1, order.indexOf(selected) + step))] ?? "";
        scroll = 0;
      }
      if (key.name === "q") return quit();
      sure = armed;
      press(text ?? "")
        .catch(tell)
        .finally(() => {
          if (text !== "x") sure = "";
          dirty = true;
        });
    };
    const onResize = () => (screen.reset(), draw());
    const timer = setInterval(() => {
      tick++;
      if (dirty || sessions.list.some((s) => s.startedAt)) draw();
    }, 120);

    emitKeypressEvents(input);
    input.setRawMode?.(true);
    input.resume();
    input.on("keypress", onKey);
    output.on("resize", onResize);
    screen.start();
    draw();
    const done = quit;
    quit = () => {
      clearInterval(timer);
      input.off("keypress", onKey);
      output.off("resize", onResize);
      done();
    };
  });

  const going = sessions.list.filter((s) => s.startedAt).length;
  await sessions.close();
  input.setRawMode?.(false);
  input.pause();
  screen.stop();
  unlock();
  if (going) output.write(`${going} session${going === 1 ? "" : "s"} paused. Run tern here again to continue.\n`);
}
