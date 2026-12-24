/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/s8-session-random-rows.mjs
 *	@Date: 2026-12-23T12:25:13-08:00 (1798057513)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T12:25:13-08:00 (1798057513)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The random run of slice S8 (CLDMV/digby#13): many sessions on one engine, with random chunk sizes, random slow
 * answers (a held resolver whose calls are let go in any order), random `drain`, and random ends and destroys. Each world is
 * checked against a simple model: every query of a stream that is not destroyed is answered exactly once, no query is answered
 * that was not asked, and the limits of the session are never passed (at most `tcp.pipeline` unanswered, nothing started while the
 * last `write()` said false, no read while the list holds a message). The generator is mulberry32. The run prints how many
 * different worlds it made, and two faults, made by changing the session's text (a slot that is never given back; a read while
 * the list is not empty), show that it finds a violation when there is one.
 */

import { readFileSync } from "node:fs";
import { makeEnv, bytesOf, TO, wire } from "../helpers/engine-env.mjs";
import { readPolicy } from "../../src/lib/engine/policy.mjs";
import { seeded } from "../helpers/reply-fixtures.mjs";
import { framed, from, settle, tick } from "../helpers/session-env.mjs";
import { peer } from "../helpers/session-env.mjs";

const SOURCE = new URL("../../src/lib/engine/session.mjs", import.meta.url);

/**
 * The session made from the file's text with one change. The file imports nothing and has one export, so its text is run as a
 * function body; no module loader is involved.
 */
export function faulty(was, now) {
	const text = readFileSync(SOURCE, "utf8");
	if (text.split(was).length !== 2) throw new Error(`the fault does not fit exactly once: ${was}`);
	const body = text.replace(was, () => now).replace("export function createSession", "function createSession");
	return { createSession: new Function(`${body}\nreturn createSession;`)() };
}

export const FAULTS = {
	slot: ["function settled() {\n\t\tunanswered--;", "function settled() {"],
	end: ["function onEnd() {\n\t\tended = true;", "function onEnd() {\n\t\tended = true;\n\t\tlist = [];\n\t\thead = 0;"],
	reading: ["if (nextTimer !== null || !canStart()) break;", "if (nextTimer !== null || !canStart()) {\n\t\t\t\t\tconst more = stream.read();\n\t\t\t\t\tif (more !== null) ingest(more);\n\t\t\t\t\tbreak;\n\t\t\t\t}"]
};

const ANSWER = { status: "failed", error: { code: 14 }, reason: "not-ready", code: null, message: null, cached: null };

/**
 * One world.
 * @returns {Promise<{ violations: string[], signature: string, queries: number, sessions: number }>}
 */
export async function world(seed, module) {
	const r = seeded(seed);
	const int = (lo, hi) => lo + Math.floor(r() * (hi - lo + 1));
	const chance = (p) => r() < p;
	const violations = [];
	const calls = [];
	const misses = {
		fetch: (args) => new Promise((resolve) => calls.push({ args, resolve })),
		flush: () => ({ displaced: 0 }),
		configure() {},
		size: () => ({ open: calls.length }),
		close() {}
	};
	const env = await makeEnv({ policy: { rrl: { rate: 0 } }, misses, seed });
	const failures = [];
	const onRejection = (reason) => failures.push(String(reason));
	process.on("unhandledRejection", onRejection);
	try {
		const { createSession } = module;
		const count = int(2, 4);
		const sessions = [];
		let trace = "";
		for (let n = 0; n < count; n++) {
			const pipeline = int(1, 8);
			const hold = chance(0.4);
			// most sessions have a long idle time; some a short one, which the clock steps can pass
			const idle = chance(0.25) ? 1000 : 120_000;
			// some sessions have more queries than one turn starts
			const total = int(3, chance(0.25) ? 160 : 40);
			const queries = Array.from({ length: total }, (_, id) => ({ id, slow: chance(0.5) }));
			const bytes = Buffer.concat(queries.map((q) => Buffer.from(framed({ id: q.id, name: q.slow ? "slow.example.net." : "www.example.com." }))));
			const chunks = [];
			for (let at = 0; at < bytes.length; ) {
				const size = chance(0.2) ? int(1, 3) : int(1, 400);
				chunks.push(bytes.subarray(at, at + size));
				at += size;
			}
			const far = peer({ hold });
			const state = { n, pipeline, hold, idle, turnStarts: 0, queries, chunks, next: 0, ended: false, destroyed: false, inflight: 0, refused: false, far };
			const settings = { current: readPolicy({ rrl: { rate: 0 }, tcp: { pipeline, idle } }) };
			// the engine as this session sees it: every start is counted, and checked against the limits
			const engine = {
				open: (args) => {
					const receive = env.engine.open(args);
					return (data, source, to) => {
						state.inflight++;
						// between two runs of this session's next-turn timer no more than 64 starts
						if (++state.turnStarts > 64) violations.push(`session ${n}: ${state.turnStarts} starts in one turn, limit 64`);
						if (state.inflight > pipeline) violations.push(`session ${n}: ${state.inflight} unanswered, limit ${pipeline}`);
						if (state.refused) violations.push(`session ${n}: a query started after write() said false`);
						const out = receive(data, source, to);
						const done = () => {
							state.inflight--;
						};
						if (out !== undefined && typeof out.then === "function") out.then(done, done);
						else done();
						return out;
					};
				}
			};
			// this session's timers: the next-turn timer (no delay) starts a new turn
			const timers = {
				set: (fn, delay) =>
					env.clock.timers.set(() => {
						if (delay === 0) state.turnStarts = 0;
						fn();
					}, delay),
				clear: (id) => env.clock.timers.clear(id)
			};
			state.session = createSession({ stream: far.stream, from: from(50 + n), to: TO, listener: "lan", engine, wire, policy: () => settings.current, timers, clock: env.clock });
			const read = far.stream.read.bind(far.stream);
			far.stream.read = (...args) => {
				// the stream itself calls read(0) to start its own reading; that takes nothing
				if (args[0] !== 0 && state.session.size().list > 0) violations.push(`session ${n}: a read while the list holds a message`);
				return read(...args);
			};
			const write = far.stream.write.bind(far.stream);
			far.stream.write = (...args) => {
				const ok = write(...args);
				if (ok === false) state.refused = true;
				return ok;
			};
			far.stream.prependListener("drain", () => {
				state.refused = false;
			});
			sessions.push(state);
			trace += `${n}:${pipeline}${hold ? "h" : ""}:${chunks.map((c) => c.length).join(",")};${queries.map((q) => (q.slow ? "s" : "f")).join("")}|`;
		}
		const live = () => sessions.filter((s) => !s.destroyed);
		const step = async () => {
			const roll = r();
			const some = live();
			if (some.length === 0) return "x";
			const s = some[int(0, some.length - 1)];
			if (roll < 0.4) {
				if (s.next < s.chunks.length) {
					s.far.send(s.chunks[s.next++]);
					return `p${s.n}`;
				}
				return "-";
			}
			if (roll < 0.62) {
				if (calls.length > 0) {
					const [call] = calls.splice(int(0, calls.length - 1), 1);
					call.resolve(ANSWER);
				}
				return "r";
			}
			if (roll < 0.75) {
				for (const t of some) if (t.hold && chance(0.5)) t.far.release();
				return "d";
			}
			if (roll < 0.8 && s.next === s.chunks.length && !s.ended) {
				s.ended = true;
				s.far.end();
				return `e${s.n}`;
			}
			if (roll < 0.83 && chance(0.3)) {
				s.destroyed = true;
				// a plain destroy, or one with an error
				if (chance(0.4)) s.far.stream.destroy(new Error("reset"));
				else s.far.stream.destroy();
				return `x${s.n}`;
			}
			if (roll < 0.9) {
				const far = chance(0.5) ? 0 : 300;
				env.clock.advance(far);
				// a quiet gap of 10 ms or more ends a turn: the next start begins a new one
				if (far > 0) for (const t of sessions) t.turnStarts = 0;
				return "t";
			}
			return "w";
		};
		const steps = int(40, 160);
		for (let i = 0; i < steps; i++) {
			trace += await step();
			await tick();
		}
		// work everything off: push what is left, let every answer and drain go, until nothing changes
		for (const s of live()) {
			while (s.next < s.chunks.length) s.far.send(s.chunks[s.next++]);
			if (chance(0.5) && !s.ended) {
				s.ended = true;
				s.far.end();
			}
		}
		for (let round = 0; round < 3000; round++) {
			const before = sessions.reduce((n, s) => n + s.far.state.writes + s.far.count(), 0) + calls.length;
			while (calls.length > 0) calls.shift().resolve(ANSWER);
			for (const s of live()) s.far.release();
			env.clock.advance(0);
			await settle(3);
			const after = sessions.reduce((n, s) => n + s.far.state.writes + s.far.count(), 0) + calls.length;
			if (round > 3 && before === after && calls.length === 0 && live().every((s) => s.far.held() === 0)) break;
		}
		let asked = 0;
		for (const s of sessions) {
			const ids = s.far.ids();
			const seen = new Map();
			for (const id of ids) seen.set(id, (seen.get(id) ?? 0) + 1);
			for (const [id, times] of seen) {
				if (times > 1) violations.push(`session ${s.n}: query ${id} answered ${times} times`);
				if (!s.queries.some((q) => q.id === id)) violations.push(`session ${s.n}: an answer for a query nobody asked: ${id}`);
			}
			asked += s.queries.length;
			// a session that ended by itself is destroyed too (autoDestroy); only the idle limit may cut one off
			const cut = s.far.state.destroyed && !s.far.state.ended;
			if (cut && !s.destroyed && s.idle > 1000) violations.push(`session ${s.n}: cut off with an idle time of ${s.idle}`);
			if (!s.destroyed && !cut) {
				for (const q of s.queries) if (!seen.has(q.id)) violations.push(`session ${s.n}: query ${q.id} never answered`);
				if (s.ended && !s.far.state.ended) violations.push(`session ${s.n}: ended by the client, not ended by the session`);
				if (s.ended && s.session.size().stream) violations.push(`session ${s.n}: the stream is still kept`);
			}
			if (s.far.state.errors > 0 && !s.destroyed) violations.push(`session ${s.n}: an error on the stream`);
			// a stream the test did not destroy was destroyed by the session: only the idle limit may do that
			if (!s.destroyed && !s.ended && s.far.state.destroyed && s.idle > 1000) violations.push(`session ${s.n}: destroyed with an idle time of ${s.idle}`);
			// whatever finished by itself holds nothing: no timer, no query, no stream
			if (!s.destroyed && s.ended) {
				const size = s.session.size();
				if (size.timers !== 0 || size.unanswered !== 0 || size.list !== 0) violations.push(`session ${s.n}: a finished session still holds ${JSON.stringify(size)}`);
			}
		}
		if (failures.length > 0) violations.push(`unhandled: ${failures.join("; ")}`);
		for (const s of sessions) s.session.close();
		await settle(2);
		if (env.clock.pending() > 0) violations.push(`${env.clock.pending()} timers left`);
		return { violations, signature: trace, queries: asked, sessions: sessions.length };
	} finally {
		process.off("unhandledRejection", onRejection);
	}
}

/** Worlds made from consecutive seeds, with the module given. */
export async function many(count, first, module) {
	const found = [];
	const signatures = new Set();
	let queries = 0;
	let sessions = 0;
	for (let i = 0; i < count; i++) {
		const out = await world(first + i, module);
		signatures.add(out.signature);
		queries += out.queries;
		sessions += out.sessions;
		if (out.violations.length > 0) found.push(out.violations[0]);
	}
	return { found, different: signatures.size, queries, sessions };
}

export const rows = [];
const row = (title, run, expect, timeout = 600_000) => rows.push({ title, run, expect, timeout });

row("8.R random: many sessions with random chunks, slow answers, drains and ends keep to the model, and three faults are found", async () => {
	const worlds = 300;
	// the generator doesn't repeat within the draws one run makes: no pair of neighbouring draws comes twice
	const probe = seeded(0x8e);
	const draws = 200_000;
	const pairs = new Set();
	let last = probe();
	for (let i = 0; i < draws; i++) {
		const next = probe();
		pairs.add(`${last}|${next}`);
		last = next;
	}
	const real = await import("../../src/lib/engine/session.mjs");
	const good = await many(worlds, 1000, real);
	const slot = await many(60, 1000, faulty(...FAULTS.slot));
	const reading = await many(60, 1000, faulty(...FAULTS.reading));
	const end = await many(60, 1000, faulty(...FAULTS.end));
	console.log(`8.R random: ${worlds} worlds, ${good.sessions} sessions, ${good.queries} queries, ${good.different} different worlds; faults found: slot never given back ${slot.found.length} of 60, read while the list is not empty ${reading.found.length} of 60, the client's end drops the list ${end.found.length} of 60`);
	return {
		generatorRepeats: pairs.size !== draws,
		manyDifferent: good.different === worlds,
		violations: good.found,
		faultSlot: slot.found.length > 0,
		faultReading: reading.found.length > 0,
		faultEnd: end.found.length > 0
	};
}, { generatorRepeats: false, manyDifferent: true, violations: [], faultSlot: true, faultReading: true, faultEnd: true });
