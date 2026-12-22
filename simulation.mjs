/** Architecture: this module owns only deterministic room rules and the action API.
 * world.mjs fixes tile IDs and navigation; entities.mjs creates rooms and tickets.
 * Tick order is clock/guests, held player work, worker dispatch, each tile's
 * incident then station then cargo work, and finally economy every tenth tick.
 * network.mjs, room-adapter.mjs, http-adapter.mjs, and persistence.mjs own I/O.
 * A supplied game.random function controls defect rolls; absent one, normal
 * gameplay still uses Math.random. Save migration retains legacy flags while
 * ticket-lifecycle.mjs records progress separately from cargo location.
 */
import {
  dirs,
  skills,
  next,
  walkNext,
  kiosks,
  tools,
  stationIds,
} from "./world.mjs";
import {
  fresh,
  migrate,
  qaOdds,
  defectChance,
  makeTicket,
  ticket,
} from "./entities.mjs";
import { infect } from "./incidents.mjs";
import { release } from "./economy.mjs";
import { dispatchAutomation, stepStationTile } from "./automation.mjs";
import { routeCargoTile } from "./conveyor.mjs";
import { stepIncidentTile } from "./incidents.mjs";
import { stepEconomy } from "./economy.mjs";
import { dock, free, lay } from "./construction.mjs";
import {
  completeDevelopment,
  rejectTicket,
  approveTicket,
  needsDevelopment,
  needsReview,
  isReviewed,
} from "./ticket-lifecycle.mjs";
/** @typedef {import("./game-types.mjs").Game} Game */
/** @typedef {import("./game-types.mjs").Player} Player */
/** @typedef {import("./game-types.mjs").Tile} Tile */
/** @typedef {[string, number, string, number?]} ActionContext */
/** @type {Set<number>} */
const fixedStations = new Set([
  stationIds.Dev,
  stationIds.QA,
  stationIds.Repo,
  stationIds.DB,
]);
/** @param {Game} g @param {Player} p @param {Tile} t */
function work(g, p, t) {
  if (t.fire) {
    if (++p.timer >= 25) {
      t.fire = 0;
      delete t.b;
      p.timer = 0;
      g.log = t.k === "Repo" ? "Passwords rotated" : "Server restarted";
    }
    return;
  }
  let b = p.b;
  if (!b || b.dirty) return;
  let s = b.parts[0] ?? b.bugs.find((x) => p.xp[x] >= (b.rank ?? Infinity));
  if (t.k === "Dev" && s != null) {
    if (++p.timer >= Math.ceil(15 / (1 + p.xp[s] * 0.25))) {
      p.timer = 0;
      completeDevelopment(b, s, !!b.parts.length);
      p.xp[s]++;
      g.log = skills[s] + " complete • " + b.name;
    }
  } else if (t.k === "QA" && needsReview(b)) {
    if (++p.timer >= 10) {
      p.timer = 0;
      let found = b.bugs.filter((x) => p.xp[x] >= (b.rank ?? 1));
      const failed = rejectTicket(b, found);
      if (!failed) approveTicket(b);
      const rank = b.rank;
      g.log = failed
        ? "Review failed • return to Dev"
        : rank != null && rank > 0 && b.done.some((x) => p.xp[x] < rank)
          ? "Low expertise • test before shipping"
          : "Reviewed • Merge at Repo";
    }
  } else if (t.k === "Repo" && isReviewed(b) && !g.tiles[stationIds.DB].fire) {
    release(g, b);
    delete p.b;
  }
}

/** @param {Game} g @param {Player} p @returns {ActionContext} */
function context(g, p) {
  let i = p.i,
    t = g.tiles[i],
    k = dock(g, i),
    b = p.b;
  let near =
    i >= 91
      ? []
      : [p.dir, 0, 1, 2, 3].map((d) => next(i, d)).filter((n) => n >= 0);
  if (!g.app) {
    const n = near.find((j) => kiosks[j] && kiosks[j] !== g.last);
    return n == null
      ? ["wait", i, "Walk beside an app kiosk"]
      : ["launch", n, "Launch " + kiosks[n]];
  }
  let target = near.find((n) => g.tiles[n].fire && g.tiles[n].k);
  if (p.load) {
    if (i >= 106) return ["wait", i, "Return to factory"];
    if (i >= 91) return ["return", i, "Return " + p.load];
    if (["Cable", "Belt", "Bridge"].includes(p.load))
      return ["route", i, (p.routing ? "Finish " : "Start ") + p.load];
    if (["Reject", "Switch"].includes(p.load))
      return t.belt == null
        ? ["wait", i, "Need belt underfoot"]
        : ["rule", i, "Set " + p.load];
    let n = next(i, p.dir);
    return free(g, n)
      ? ["place", n, "Place " + p.load]
      : ["wait", i, "Need clear space ahead"];
  }
  if (i >= 106) {
    if (b) return ["wait", i, "Finish ticket first"];
    if (g.cooldown)
      return ["wait", i, "Available in " + Math.ceil(g.cooldown / 10) + "s"];
    if (i === 110) return ["meet", i, "Hold to meet", 20];
    if (i === 116) return ["stream", i, "Hold to stream", 35];
    return ["wait", i, "Stand on Meet or Stream"];
  }
  if (!b && t.wire) return ["cut", i, "Unplug"];
  if (target != null) return ["repair", target, "Hold to repair", 25];
  if (b) {
    let goal = b.dirty
      ? "DB"
      : needsDevelopment(b)
        ? "Dev"
        : needsReview(b)
          ? "QA"
          : g.tiles[stationIds.DB].fire
            ? "DB"
            : "Repo";
    let n = near.find((j) => g.tiles[j].k === goal);
    if (n != null) {
      if (b.dirty) return ["discard", n, "Discard"];
      if (goal === "Repo") return ["merge", n, "Merge"];
      return goal === "Dev"
        ? [
            "code",
            n,
            "Hold to code",
            Math.ceil(15 / (1 + p.xp[b.parts[0]] * 0.25)),
          ]
        : ["review", n, "Hold to review", 10];
    }
    return [t.b ? "wait" : "drop", i, "Drop · Next " + goal];
  }
  if (t.b) return ["take", i, "Pick up"];
  if (k) return ["load", i, "Take " + k];
  if (i >= 91) return ["wait", i, "Choose supplies"];
  if (t.high != null || t.belt != null) return ["remove", i, "Lift belt"];
  for (let n of near) {
    let u = g.tiles[n];
    if (u.b || u.k === "Inbox") return ["take", n, "Get ticket"];
    if (u.k === "Cloud") return ["cloud", n, "Shift compute"];
    if (u.k && !fixedStations.has(n)) return ["move", n, "Move " + u.k];
  }
  return ["wait", i, "Inbox · Storage left · Meetings right"];
}
/** @param {Game} g @param {Player} p */
function interact(g, p) {
  let [op, n] = context(g, p),
    t = g.tiles[n];
  if (n !== p.i) p.dir = dirs.indexOf(n - p.i);
  switch (op) {
    case "meet":
    case "stream":
      p.hold = true;
      p.timer = 0;
      break;
    case "load":
      p.load = dock(g, n);
      break;
    case "move":
      p.load = t.k;
      delete t.k;
      break;
    case "return":
      delete p.load;
      p.routing = false;
      break;
    case "place":
      t.k = p.load;
      delete p.load;
      break;
    case "route":
      lay(t, p.load ?? "", p.dir);
      if (p.routing) delete p.load;
      p.routing = !!p.load;
      break;
    case "rule":
      if (p.load === "Switch") t.lift = !t.lift;
      else t.reject = p.dir;
      delete p.load;
      break;
    case "remove":
      if (t.high != null) {
        if (t.upper) return;
        delete t.high;
        delete t.lift;
      } else {
        delete t.belt;
        delete t.reject;
      }
      break;
    case "cut":
      delete t.wire;
      t.fire = 0;
      break;
    case "merge":
      work(g, p, t);
      break;
    case "repair":
    case "code":
    case "review":
    case "cloud":
      input(g, p, "act");
      break;
    case "discard":
    case "drop":
    case "take":
      input(g, p, "take");
      break;
  }
}
/** @param {Game} g @param {Player | undefined} p @param {string} a */
function input(g, p, a) {
  if (!p) return;
  if (!g.app && !/^[0-3]$/.test(a)) {
    const [op, n] = context(g, p);
    if (a === "use" && op === "launch") {
      g.app = kiosks[n];
      g.users = 1;
      g.log = "Collect a ticket at Inbox";
    }
    return;
  }
  if (a.startsWith("upgrade") && g.credits) {
    let x = Number(a.slice(7));
    if ([0, 1, 2].includes(x)) {
      if ([g.auto, g.tests, g.racks][x]) {
        g.cpu[x]++;
        g.credits--;
        return;
      }
      g.credits--;
      if (x === 0) g.auto = true;
      if (x === 1) g.tests = true;
      if (x === 2) g.racks = true;
    }
    return;
  }
  if (a === "stop") {
    p.hold = false;
    p.timer = 0;
    return;
  }
  if (a === "use") return interact(g, p);
  let d = dirs[p.dir],
    i = next(p.i, p.dir),
    t = g.tiles[i],
    here = g.tiles[p.i];
  if (/^[0-3]$/.test(a)) {
    p.hold = false;
    p.timer = 0;
    p.dir = +a;
    let n = walkNext(p.i, p.dir),
      u = g.tiles[n];
    if (!u || u.k || (!g.app && kiosks[n] && kiosks[n] !== g.last)) return;
    if (u.b && u.belt != null) {
      let v = dirs
        .map((_, j) => g.tiles[next(n, j)])
        .find((v) => v && !v.k && !v.b && v.belt == null);
      if (!v) return;
      v.b = u.b;
      delete u.b;
    }
    if (p.routing) {
      if (n >= 91) return;
      lay(here, p.load ?? "", p.dir);
      lay(u, p.load ?? "", p.dir);
    }
    p.i = n;
    return;
  }
  if (a === "take") {
    let u = here.b ? here : t;
    if (p.b?.dirty && t?.k === "DB") {
      delete p.b;
      g.log = "Discarded contaminated cargo";
      return;
    }
    if (!p.b && u?.b) {
      p.b = u.b;
      delete u.b;
    } else if (!p.b && t?.k === "Inbox")
      p.b = g.faults
        ? makeTicket(g, "Patch", [g.app === "Loop" ? 0 : 1], { fix: true })
        : ticket(g);
    else if (p.b && !here.b) {
      here.b = p.b;
      delete p.b;
    }
    return;
  }
  if (a === "act" && t) {
    if (t.k === "Cloud" && !t.fire) {
      let j = p.pool ?? 0;
      g.cpu[j] += 1;
      g.cpu[(j + 2) % 3]--;
      p.pool = (j + 1) % 3;
      if (g.cpu.some((x) => x < 0)) {
        g.cpu[j]--;
        g.cpu[(j + 2) % 3]++;
      }
      return;
    }
    p.hold = true;
    p.timer = 0;
  }
}
/** @param {Game} g */
function tick(g) {
  if (!g.app) return;
  g.clock++;
  if (g.cooldown) g.cooldown--;
  if (g.remaining && !--g.remaining) {
    g.bonus = 0;
    g.log = "Guest session ended";
  }

  let T = g.tiles;
  for (let p of g.p)
    if (p.hold) {
      let action = context(g, p);
      if (action[0] === "meet" || action[0] === "stream") {
        if (++p.timer >= (action[3] ?? Infinity)) {
          const stream = action[0] === "stream";
          g.bonus = stream
            ? Math.max(10, g.users)
            : Math.max(5, Math.ceil(g.users / 2));
          g.remaining = stream ? 300 : 600;
          g.cooldown = g.remaining + 150;
          g.log = stream ? "Stream live" : "Client meeting";
          p.hold = false;
          p.timer = 0;
        }
        continue;
      }
      if (!action[3] || action[1] !== next(p.i, p.dir)) {
        p.hold = false;
        p.timer = 0;
      } else work(g, p, T[action[1]]);
    }
  // Preserve the original order: players, dispatch, then each tile's
  // incident, station work, and cargo movement before economy churn.
  const agents = dispatchAutomation(g);
  if (g.clock % 5 === 0)
    T.forEach((tile, index) => {
      stepIncidentTile(g, tile, index);
      if (!stepStationTile(g, tile, index, agents))
        routeCargoTile(g, tile, index);
    });
  if (g.clock % 10 === 0) stepEconomy(g);
}

/** Apply one player action by stable seat ID. Returns false for a missing seat.
 * @param {Game} game @param {number} playerId @param {string} action
 */
export function applyAction(game, playerId, action) {
  const player = game.p.find((seat) => seat.id === playerId);
  if (!player) return false;
  input(game, player, action);
  return true;
}

/** Advance an isolated room by an exact number of 100 ms simulation steps.
 * @param {Game} game @param {number} [steps] @returns {Game}
 */
export function advance(game, steps = 1) {
  for (let step = 0; step < steps; step++) tick(game);
  return game;
}

export {
  kiosks,
  fresh,
  tick,
  input,
  tools,
  context,
  dock,
  migrate,
  qaOdds,
  defectChance,
  walkNext,
};
