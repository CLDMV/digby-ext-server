/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/miss.mjs
 *	@Date: 2026-12-23T09:00:00-08:00 (1798045200)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T09:00:00-08:00 (1798045200)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The misses (CLDMV/digby#13, sections 8.2 and 8.3): one resolver call per question, the limits on queries
 * waiting for it, the deadline, and the stale answers. `fetch` never rejects. Time comes only from the injected clock and
 * timers, and nothing is left behind after `close()` or after a deadline.
 */

const TYPE_CNAME = 5;
const TYPE_SOA = 6;
/** Lookups that may ask servers at once (section 8.2). */
const ISOLATED_LIMIT = 20;

/** The extended error (RFC 8914 section 4) for each rejection code of section 3.3. */
const EXTENDED = Object.freeze({ timeout: 22, unreachable: 23, bogus: 6 });

/**
 * The result of a miss that has a good answer.
 * @param {object} entry
 * @returns {{ status: "ok", entry: object }}
 */
function ok(entry) {
	return { status: "ok", entry };
}

/**
 * A stale answer is sent in the place of a failure, with TTLs of 30 and AD 0 (section 8.3). Extended error 3, or 19 for NXDOMAIN.
 * @param {object} entry
 * @param {string} reason - why: `retry`, `wait`, `limit`, `deadline` or `failed`
 * @returns {object}
 */
function stale(entry, reason) {
	return { status: "stale", entry, error: { code: entry.answer.rcode === 3 ? 19 : 3 }, reason };
}

/**
 * The client gets SERVFAIL, with an extended error when there is one.
 * @param {{ code: number } | null} error
 * @param {string} reason
 * @param {object} [more] - `code`, `message` and `cached`
 * @returns {object}
 */
function failed(error, reason, more = {}) {
	return { status: "failed", error, reason, code: more.code ?? null, message: more.message ?? null, cached: more.cached ?? null };
}

/**
 * Fold a name to lower case. Names from the codec are plain ASCII.
 * @param {string} name
 * @returns {string}
 */
function fold(name) {
	return name.toLowerCase();
}

/**
 * Check an answer for the shape of section 3.3.
 * @param {unknown} answer
 * @returns {boolean}
 */
function wellFormed(answer) {
	if (answer === null || typeof answer !== "object") return false;
	const { rcode, answers, authorities, next } = answer;
	if (!Number.isInteger(rcode) || rcode < 0 || rcode > 4095) return false;
	if (!Array.isArray(answers) || !Array.isArray(authorities)) return false;
	let last = null;
	for (const list of [answers, authorities]) {
		for (const record of list) {
			if (record === null || typeof record !== "object" || !Number.isInteger(record.type)) return false;
			if (!Number.isFinite(record.ttl) || record.ttl < 0) return false;
			if (record.type === TYPE_SOA) {
				const minimum = record.data?.minimum;
				if (!Number.isFinite(minimum) || minimum < 0) return false;
			}
			if (record.type === TYPE_CNAME) {
				if (record.data === null || typeof record.data !== "object" || typeof record.data.target !== "string") return false;
				if (list === answers) last = record.data.target;
			}
		}
	}
	if (next === null || next === undefined) return true;
	return typeof next === "string" && last !== null && fold(next) === fold(last);
}

/**
 * What a rejection means: its code, the extended error that goes with it, and its message.
 * @param {unknown} err
 * @returns {{ code: string | null, error: { code: number } | null, message: string | null }}
 */
function readRejection(err) {
	const code = err !== null && typeof err === "object" && typeof err.code === "string" ? err.code : null;
	const message = err !== null && typeof err === "object" && typeof err.message === "string" ? err.message : null;
	const extended = code !== null && Object.hasOwn(EXTENDED, code) ? EXTENDED[code] : null;
	return { code, error: extended === null ? null : { code: extended }, message };
}

/**
 * Make the misses.
 * @param {object} options
 * @param {object} options.stats - the engine counters; `pending.now`, `pending.refused` and `fault` are raised here
 * @param {{ now: () => number }} options.clock
 * @param {{ set: Function, clear: Function }} options.timers
 * @param {object} options.policy - `pending.*` and `stale.*` are read
 * @param {object} options.cache - the cache of cache.mjs
 * @param {Function | null} options.resolve - section 3.3, or null while there is no resolver
 * @returns {{ fetch: Function, configure: Function, size: Function, close: Function }}
 */
export function createMiss({ stats, clock, timers, policy, cache, resolve }) {
	let current = policy;
	let closed = false;
	/** @type {Map<string, object>} the calls a client's query started, by key: the ones others may join */
	const calls = new Map();
	/** @type {Set<object>} the isolated calls, which nobody joins */
	const isolatedCalls = new Set();
	/** @type {Map<string, number>} queries waiting, by client address */
	const perAddress = new Map();
	let waiting = 0;

	function release(waiter) {
		waiting--;
		stats.pending.now--;
		const left = perAddress.get(waiter.address) - 1;
		if (left === 0) perAddress.delete(waiter.address);
		else perAddress.set(waiter.address, left);
	}

	function settle(waiter, result) {
		if (waiter.done) return;
		waiter.done = true;
		timers.clear(waiter.timer);
		waiter.call?.waiters.delete(waiter);
		if (!waiter.isolated) release(waiter);
		waiter.resolve(result);
	}

	/** What a waiter gets when the call failed. */
	function failure(waiter, why) {
		const { code, error, message } = why;
		// A read-only lookup is told so, with the age of the copy, and never given the stale answer (section 12.3)
		if (waiter.isolated && code === "read-only") {
			let cached = null;
			if (waiter.stale !== null) {
				const now = clock.now();
				cached = { age: Math.floor((now - waiter.stale.stored) / 1000), expired: Math.floor((now - waiter.stale.expires) / 1000) };
			}
			return failed(error, "failed", { code, message, cached });
		}
		if (waiter.stale !== null) return stale(waiter.stale, "failed");
		return failed(error, "failed", { code, message });
	}

	function finish(call, outcome) {
		if (call.done) return;
		call.done = true;
		timers.clear(call.timer);
		if (call.isolated) isolatedCalls.delete(call);
		else if (calls.get(call.key) === call) calls.delete(call.key);
		if (outcome.abort) call.controller.abort();
		let entry = null;
		if (outcome.answer !== undefined) {
			try {
				entry = call.isolated ? cache.transient(call.info, outcome.answer) : cache.put(call.key, call.info, outcome.answer);
			} catch {
				// An answer that passed the shape check but can't be kept is a fault: the queries get a failure.
				if (!call.isolated) stats.fault++;
				outcome = { why: { code: null, error: null, message: null } };
			}
		}
		if (entry === null && !call.isolated && !outcome.closing) cache.fail(call.key, call.info, outcome.why.error);
		const waiters = [...call.waiters];
		call.waiters.clear();
		for (const waiter of waiters) {
			if (outcome.closing) settle(waiter, failed(null, "closed"));
			else settle(waiter, entry !== null ? ok(entry) : failure(waiter, outcome.why));
		}
	}

	function onAnswer(call, answer) {
		if (call.done) return;
		if (!wellFormed(answer)) {
			// a lookup raises no counter (section 12.3)
			if (!call.isolated) stats.fault++;
			finish(call, { why: { code: null, error: null, message: null } });
			return;
		}
		// RFC 9520 section 3.2: every rcode but NOERROR and NXDOMAIN is a failure, and the client gets SERVFAIL
		if (answer.rcode !== 0 && answer.rcode !== 3) {
			finish(call, { why: { code: null, error: null, message: null } });
			return;
		}
		finish(call, { answer });
	}

	function onRejection(call, err) {
		if (call.done) return;
		finish(call, { why: readRejection(err) });
	}

	function startCall(args, isolated) {
		const { key, question, route, client, stop, address, dnssec } = args;
		const controller = new AbortController();
		const info = {
			name: question.name,
			type: question.type,
			class: question.class,
			view: client.view,
			lan: Boolean(client.isLan),
			route: route?.id ?? null,
			dnssec: Boolean(dnssec?.wanted),
			unchecked: Boolean(dnssec?.unchecked)
		};
		const call = { key, info, isolated, controller, waiters: new Set(), timer: null, done: false };
		// the call's own deadline is a failure, and ends the call (section 8.2)
		const timeout = { why: { code: "timeout", error: { code: 22 }, message: null }, abort: true };
		call.timer = timers.set(() => finish(call, timeout), current.pending.deadline);
		if (isolated) isolatedCalls.add(call);
		else calls.set(key, call);
		let promise;
		try {
			promise = Promise.resolve(
				resolve(question, {
					view: client.view,
					route: route ?? null,
					dnssec: { wanted: Boolean(dnssec?.wanted), unchecked: Boolean(dnssec?.unchecked) },
					stop,
					address,
					isolated,
					signal: controller.signal
				})
			);
		} catch (err) {
			promise = Promise.reject(err);
		}
		promise.then(
			(answer) => onAnswer(call, answer),
			(err) => onRejection(call, err)
		);
		return call;
	}

	/**
	 * Ask for an answer the cache doesn't hold. Never rejects.
	 *
	 * Resolves to one of:
	 * - `{ status: "ok", entry }`: a good answer, from the call or one the query joined
	 * - `{ status: "stale", entry, error, reason }`: the expired copy, in the place of a failure (section 8.3)
	 * - `{ status: "failed", error, reason, code, message, cached }`: SERVFAIL; `error` is the extended error or null
	 * - `{ status: "busy" }`: 20 isolated calls are running already. It is its own status, not a failure, because the
	 *   caller (`lookup`) has to tell "the resolver is saturated" from "the resolver failed" and a failure would be cached
	 *
	 * The stale error is 3 ("Stale Answer"), or 19 ("Stale NXDOMAIN Answer") when the expired entry is an NXDOMAIN, as
	 * RFC 8914 names them; a caller that overrides it (section 6.8) does so on the result. A timeout is 22, unreachable 23
	 * and bogus 6, the RFC 8914 codes for those causes; other failures carry none.
	 *
	 * A call is owned by the query that starts it: `stop` and `address` of a joined call are the starter's, which is sound
	 * because the key carries the view, the LAN flag and the route that decide what they return. `dnssec` and the client
	 * fields are not part of the signature of 8.2 and belong there: the call needs the DO and CD bits, and the limits
	 * need the client's address and whether it is internal.
	 * @param {object} args
	 * @param {string} args.key - the cache key (section 8.1)
	 * @param {{ name: string, type: number, class: number }} args.question - the name folded
	 * @param {object | null} args.route - the route of section 3.3, or null
	 * @param {{ view: string, isLan: boolean, internal: boolean, address: string }} args.client
	 * @param {number} args.deadline - when the query gives up, on the clock; one deadline for the whole query
	 * @param {Function} args.stop - section 3.3
	 * @param {Function} args.address - section 3.3
	 * @param {boolean} [args.isolated] - a call for `lookup` (section 12.3)
	 * @param {{ wanted: boolean, unchecked: boolean }} [args.dnssec] - the DO and CD bits
	 * @returns {Promise<object>}
	 */
	function fetch(args) {
		if (closed) return Promise.resolve(failed(null, "closed"));
		if (resolve === null) return Promise.resolve(failed({ code: 14 }, "not-ready"));
		const { key, client } = args;
		const isolated = args.isolated === true;
		const now = clock.now();
		const found = cache.lookup(key, { touch: !isolated });
		if (found !== null && found.state === "fresh") return Promise.resolve(ok(found.entry));
		if (found !== null && found.state === "failure") return Promise.resolve(failed(found.entry.failure.error, "stored"));
		const old = found === null ? null : found.entry;
		// a failure has just been seen for this copy: send it again, without a call (section 8.3 step 3)
		if (old !== null && !isolated && old.retry > now) return Promise.resolve(stale(old, "retry"));
		const deadline = args.deadline ?? now + current.pending.deadline;
		if (deadline <= now) return Promise.resolve(old !== null ? stale(old, "deadline") : failed(null, "deadline"));
		// an isolated call may wait for a running call, but is never joined itself
		const running = calls.get(key);
		const address = client.address ?? "";
		if (!isolated) {
			const own = perAddress.get(address) ?? 0;
			const cap = client.internal ? current.pending.internal : current.pending.client;
			if (waiting >= current.pending.total || own >= cap) {
				stats.pending.refused++;
				return Promise.resolve(old !== null ? stale(old, "limit") : failed(null, "limit"));
			}
		} else if (running === undefined && isolatedCalls.size >= ISOLATED_LIMIT) {
			return Promise.resolve({ status: "busy" });
		}
		return new Promise((done) => {
			const waiter = { resolve: done, stale: old, isolated, address, done: false, timer: null, call: null };
			if (!isolated) {
				waiting++;
				stats.pending.now++;
				perAddress.set(address, (perAddress.get(address) ?? 0) + 1);
			}
			const call = running !== undefined ? running : startCall(args, isolated);
			waiter.call = call;
			call.waiters.add(waiter);
			// give up at the deadline, or sooner with a stale answer to send (section 8.3 step 2)
			let wait = deadline - now;
			let reason = "deadline";
			if (old !== null && !isolated && current.stale.wait < wait) {
				wait = current.stale.wait;
				reason = "wait";
			}
			waiter.timer = timers.set(() => settle(waiter, old !== null ? stale(old, reason) : failed(null, "deadline")), wait);
		});
	}

	return {
		fetch,

		/** Replace the policy. It applies to the next call and the next query. */
		configure(next) {
			current = next;
		},

		/** @returns {{ calls: number, isolated: number, waiting: number, addresses: number }} */
		size() {
			return { calls: calls.size, isolated: isolatedCalls.size, waiting, addresses: perAddress.size };
		},

		/** End every call and settle every waiter. Nothing is left running, and nothing new starts. */
		close() {
			closed = true;
			const why = { code: "closed", error: null, message: null };
			for (const call of [...calls.values(), ...isolatedCalls]) finish(call, { why, abort: true, closing: true });
		}
	};
}
