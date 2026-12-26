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
 * @fileoverview The misses (CLDMV/digby#13, sections 8.2, 8.3 and 21): one resolver call per question, the limits on queries
 * waiting for it and on calls running, the deadline, and the stale answers. Apart from a `TypeError` for a missing `strict`,
 * `dnssec` or `zones`, `fetch` never rejects. Time comes only from the injected clock and timers, and nothing is left behind
 * after `close()` or after a deadline.
 */

const TYPE_CNAME = 5;
const TYPE_SOA = 6;
const TYPE_DNAME = 39;
const TYPE_RRSIG = 46;
/** Lookups that may ask servers at once (section 8.2). */
const ISOLATED_LIMIT = 20;
/**
 * What a client counts under when nothing else is given: its own address. The engine gives `clientKey` of address.mjs.
 * @param {{ address?: string }} client
 * @returns {string}
 */
function addressOf(client) {
	return client.address ?? "";
}

/** The most refreshes that run at once, and the most of them for one client that isn't internal (CLDMV/digby#112). */
const REFRESH_LIMIT = 50;
const REFRESH_CLIENT_LIMIT = 10;

/** The most different questions to `address` one call may note (clause 1). A call that asked more keeps nothing. */
const ASKED_LIMIT = 64;

/** The extended error (RFC 8914 section 4) for each rejection code of section 3.3. */
const EXTENDED = Object.freeze({ timeout: 22, unreachable: 23, bogus: 6, unready: 14 });

/** Rejections of the resolver that say nothing about the name: the next question asks again. */
const NOT_KEPT = Object.freeze(["busy", "unready", "loop"]);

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
 * @param {object} [more] - `code`, `message`, `cached` and `zones`: the zones index the failed call began with, null when there is none
 * @returns {object}
 */
function failed(error, reason, more = {}) {
	return { status: "failed", error, reason, code: more.code ?? null, message: more.message ?? null, cached: more.cached ?? null, zones: more.zones ?? null };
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
 * Every strict ancestor of the names given, by whole labels: `a\.example.net.` has `net.` and not `example.net.`, and every name but the
 * root has the root. Collected once, so that a part with many DNAMEs is not compared with the whole chain for each of them. The names are
 * cut here and not by `names.mjs`, because this file imports nothing.
 * @param {Iterable<string>} names - folded
 * @returns {Set<string>}
 */
function ancestors(names) {
	const above = new Set();
	for (const name of names) {
		if (name === ".") continue;
		above.add(".");
		for (let i = 0; i < name.length - 1; i++) {
			if (name[i] === "\\") i++; // an escaped character ends no label; of a `\DDD` the two digits that follow aren't dots either
			else if (name[i] === ".") above.add(name.slice(i + 1));
		}
	}
	return above;
}

/**
 * Whether the DNAMEs and RRSIGs of a part belong with the chain (F2): a DNAME only when its owner is a strict ancestor of a name of the
 * chain, or, for a DNAME question, the end of the chain; an RRSIG only at a name of the chain or at the owner of such a DNAME. The
 * target of a DNAME is never read.
 * @param {object[]} answers
 * @param {Set<string>} chain - the folded names of the chain, the question's first
 * @param {string} end - the folded end of the chain
 * @param {number} type - the question's type
 * @returns {boolean}
 */
function signed(answers, chain, end, type) {
	const above = new Set();
	const over = answers.some((record) => record.type === TYPE_DNAME) ? ancestors(chain) : above;
	for (const record of answers) {
		if (record.type !== TYPE_DNAME) continue;
		const owner = fold(record.name);
		if ((type === TYPE_DNAME && owner === end) || over.has(owner)) above.add(owner);
		else return false;
	}
	return answers.every((record) => record.type !== TYPE_RRSIG || chain.has(fold(record.name)) || above.has(fold(record.name)));
}

/**
 * Whether the CNAMEs of a part are ONE chain in order from the question's name (section 3.3, 21.7), for a question of any type but CNAME
 * and ANY. Each CNAME's owner is where the one before it ended, no name is visited twice, and `next` is where the chain ended. With
 * no `next`, the records that are not CNAME, RRSIG or DNAME belong to the end of the chain, which is the question's own name when
 * there is no chain: so a name of ours can't be given an address that the chain never reached. With a `next` the part holds only the
 * chain and its signatures. Letter case doesn't matter.
 * @param {object[]} answers
 * @param {string} name - the question's name
 * @param {unknown} next
 * @param {number} type - the question's type
 * @returns {boolean}
 */
function chained(answers, name, next, type) {
	let current = fold(name);
	const seen = new Set([current]);
	let links = 0;
	for (const record of answers) {
		if (typeof record.name !== "string") return false;
		if (record.type !== TYPE_CNAME) continue;
		if (fold(record.name) !== current) return false;
		const target = fold(record.data.target);
		if (seen.has(target)) return false;
		seen.add(target);
		current = target;
		links++;
	}
	if (next !== null && next !== undefined) {
		if (typeof next !== "string" || links === 0 || fold(next) !== current) return false;
		// a part that goes on holds only the chain and its signatures (section 3.3)
		return answers.every((record) => record.type === TYPE_CNAME || record.type === TYPE_RRSIG || record.type === TYPE_DNAME) && signed(answers, seen, current, type);
	}
	for (const record of answers) {
		if (record.type === TYPE_CNAME || record.type === TYPE_RRSIG || record.type === TYPE_DNAME) continue;
		if (fold(record.name) !== current) return false;
	}
	return signed(answers, seen, current, type);
}

/**
 * Check an answer for the shape of section 3.3.
 * @param {unknown} answer
 * @param {{ name: string, type: number }} question
 * @param {(type: number) => boolean} followsNone - of the cache
 * @returns {boolean}
 */
function wellFormed(answer, question, followsNone) {
	if (answer === null || typeof answer !== "object") return false;
	const { rcode, answers, authorities, next } = answer;
	if (!Number.isInteger(rcode) || rcode < 0 || rcode > 4095) return false;
	if (!Array.isArray(answers) || !Array.isArray(authorities)) return false;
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
			}
		}
	}
	// an error reply is a failure whatever its records say, so a badly ordered chain in one is no fault
	if (rcode !== 0 && rcode !== 3) return true;
	if (!followsNone(question.type)) return chained(answers, question.name, next, question.type);
	// a CNAME or ANY question is about the records at the name itself: nothing is followed, so there is no next and nothing else is owned
	if (next !== null && next !== undefined) return false;
	// still nothing is followed, but the DNAME a made-up CNAME came from, and its RRSIG, are sent beside it (RFC 6672 section 3.2): a
	// DNAME at a strict ancestor of the name asked, and an RRSIG over type DNAME at such an owner, with the CNAME at the name itself
	const own = fold(question.name);
	const over = ancestors([own]);
	const above = new Set();
	let alias = false;
	for (const record of answers) {
		if (typeof record.name !== "string") return false;
		const owner = fold(record.name);
		if (owner === own) alias ||= record.type === TYPE_CNAME;
		else if (record.type === TYPE_DNAME && over.has(owner)) above.add(owner);
	}
	if (above.size > 0 && !alias) return false;
	return answers.every((record) => {
		const owner = fold(record.name);
		if (owner === own) return true;
		return above.has(owner) && (record.type === TYPE_DNAME || (record.type === TYPE_RRSIG && record.data?.typeCovered === TYPE_DNAME));
	});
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
	return { code, error: extended === null ? null : { code: extended }, message, kept: !NOT_KEPT.includes(code) };
}

/**
 * A copy of what `address` was given as `from`, deep for plain objects and lists and cut at 8 levels: whatever `address` may
 * read from it is kept, so asking again with the copy gives the same answer as with the original (clause 1). Functions are left out.
 * @param {unknown} value
 * @param {number} [depth]
 * @returns {unknown}
 */
function copyFrom(value, depth = 0) {
	if (value === null || value === undefined) return null;
	if (typeof value !== "object") return typeof value === "function" ? undefined : value;
	if (depth >= 8) return null;
	if (Array.isArray(value)) return value.map((item) => copyFrom(item, depth + 1) ?? null);
	const out = {};
	for (const key of Object.keys(value)) {
		const copy = copyFrom(value[key], depth + 1);
		if (copy !== undefined) out[key] = copy;
	}
	return out;
}

/**
 * Make the misses.
 * @param {object} options
 * @param {object} options.stats - the engine counters; `pending.now`, `pending.refused`, `prefetch.*` and `fault` are raised here
 * @param {{ now: () => number }} options.clock
 * @param {{ set: Function, clear: Function }} options.timers
 * @param {object} options.policy - `pending.*` and `stale.*` are read
 * @param {object} options.cache - the cache of cache.mjs
 * @param {Function | null} options.resolve - section 3.3, or null while there is no resolver
 * @param {(client: object) => string} [options.network] - the key a client counts under in `pending.client` and `pending.internal`
 *   (CLDMV/digby#80), called once for each query that counts. The default is the client's own address. The one for the engine
 *   groups an outside IPv6 client by its /56; a key that is not a string, or a call that throws, counts as the address (and a fault)
 * @returns {{ fetch: Function, refresh: Function, flush: Function, configure: Function, size: Function, close: Function }}
 */
export function createMiss({ stats, clock, timers, policy, cache, resolve, network = addressOf }) {
	let current = policy;
	let closed = false;
	/** @type {Map<string, object>} the calls that hold a place for their key: the ones others may join */
	const calls = new Map();
	/** @type {Set<object>} every call a client's query started and that has not ended, in a place or not */
	const open = new Set();
	/** @type {Map<string, number>} open calls, by the key of the query that started them */
	const openPerAddress = new Map();
	/** @type {Set<object>} the calls `refresh` started and that have not ended: they are not in `open` */
	const refreshes = new Set();
	/** @type {Map<string, number>} those, by the key of the client whose question set them off */
	const refreshPerAddress = new Map();
	/** @type {Set<object>} the isolated calls, which nobody joins */
	const isolatedCalls = new Set();
	/** @type {Map<string, number>} queries waiting, by the key of the client (`network`) */
	const perAddress = new Map();
	let waiting = 0;
	/** lookups waiting on a client's call: they count with the isolated calls (section 21.5) */
	let joiners = 0;

	/** Add to a count kept by key, which leaves the map at 0. */
	function tally(map, key, by) {
		const count = (map.get(key) ?? 0) + by;
		if (count === 0) map.delete(key);
		else map.set(key, count);
	}

	/** The key a client counts under. A `network` that throws, or gives no string, counts as the address, and a fault. */
	function keyOf(client) {
		let key;
		try {
			key = network(client);
		} catch {
			key = null;
		}
		if (typeof key === "string") return key;
		stats.fault++;
		return client.address ?? "";
	}

	function release(waiter) {
		waiting--;
		stats.pending.now--;
		// back under the key it was taken with, whatever the client is now
		tally(perAddress, waiter.counted, -1);
	}

	function settle(waiter, result) {
		if (waiter.done) return;
		waiter.done = true;
		timers.clear(waiter.timer);
		timers.clear(waiter.again);
		waiter.call?.waiters.delete(waiter);
		if (!waiter.isolated) release(waiter);
		else if (waiter.joined) joiners--;
		waiter.resolve(result);
	}

	/**
	 * What the cache has for a waiter now, by its own zones and the policy of now (section 21.6): a fresh answer, or an expired
	 * copy that may still be sent. A stored failure is not used, the reply has the reason of the query's own call. A lookup's
	 * look moves nothing in the use order, makes no body and removes nothing.
	 */
	function look(waiter) {
		const found = cache.lookup(waiter.key, { zones: waiter.zones, address: waiter.asker, stop: waiter.stop, touch: !waiter.isolated });
		return found === null || found.state === "failure" ? null : found;
	}

	/**
	 * A look that may throw: the throw counts as nothing found, so the ordinary failure follows, and it is a fault (not for a lookup),
	 * once for the whole query however many of its looks throw (F5).
	 */
	function lookSafely(waiter) {
		try {
			return look(waiter);
		} catch {
			if (!waiter.isolated && !waiter.faulted) {
				waiter.faulted = true;
				stats.fault++;
			}
			return null;
		}
	}

	/** What a waiter gets when the call failed. `zones` is the index the call began with. */
	function failure(waiter, why, zones) {
		const { code, error, message } = why;
		const found = look(waiter);
		if (found !== null && found.state === "fresh") return ok(found.entry);
		// A read-only lookup is told so, with the age of the copy, and never given the stale answer (section 12.3)
		if (waiter.isolated && code === "read-only") {
			let cached = null;
			if (found !== null) {
				const now = clock.now();
				cached = { age: Math.floor((now - found.entry.stored) / 1000), expired: Math.floor((now - found.entry.expires) / 1000) };
			}
			return failed(error, "failed", { code, message, cached, zones });
		}
		if (found !== null) return stale(found.entry, "failed");
		return failed(error, "failed", { code, message, zones });
	}

	/** The query's own deadline is here while its call runs: the copy there is, else SERVFAIL with extended error 22 (L1). */
	function atDeadline(waiter) {
		const found = lookSafely(waiter);
		if (found !== null) settle(waiter, found.state === "fresh" ? ok(found.entry) : stale(found.entry, "deadline"));
		else settle(waiter, failed({ code: 22 }, "deadline"));
	}

	/** `stale.wait` has passed: send what the cache has, or wait on to the deadline with a second timer (clause 7). */
	function atWait(waiter) {
		const found = lookSafely(waiter);
		if (found !== null) {
			settle(waiter, found.state === "fresh" ? ok(found.entry) : stale(found.entry, "wait"));
			return;
		}
		waiter.again = timers.set(() => atDeadline(waiter), Math.max(0, waiter.deadline - clock.now()));
	}

	function finish(call, outcome) {
		if (call.done) return;
		call.done = true;
		timers.clear(call.timer);
		let stores = false;
		const placed = call.place;
		if (call.isolated) isolatedCalls.delete(call);
		else {
			// a call that lost its place, was flushed, or asked too much stores nothing (section 21.1 point 5)
			stores = placed && !call.overflow;
			if (calls.get(call.key) === call) calls.delete(call.key);
			// given back where it was counted
			(call.refresh ? refreshes : open).delete(call);
			tally(call.refresh ? refreshPerAddress : openPerAddress, call.starter, -1);
		}
		call.place = false;
		if (outcome.abort) call.controller.abort();
		// null: asked nothing. An empty list: asked too much to note, which `cache.check` takes for no other zones.
		const asked = call.overflow || call.asked.size > 0 ? [...call.asked.values()] : null;
		const detail = { asked, zones: call.zones, address: call.address, stop: call.stop, born: call.born };
		let entry = null;
		let faulted = outcome.faulted === true;
		// a failure the engine made itself has no `kept`, and is kept
		const kept = outcome.why?.kept !== false;
		if (call.refresh && !outcome.closing && cache.live(call.key)) {
			// the old answer is still good, so nothing but a new one worth keeping may replace it, also when a query it doesn't hold for waits
			entry = renew(call, outcome, detail, stores, placed);
			if (entry === null) outcome = { why: outcome.why ?? { code: null, error: null, message: null } };
			deliver(call, outcome, entry);
			return;
		}
		if (call.refresh && !outcome.closing && outcome.answer === undefined) stats.prefetch.failed++;
		// Whatever the cache throws, the queries waiting on this call get their result (stale answer or failure) and the fault is counted once.
		try {
			if (outcome.answer !== undefined) {
				try {
					entry = stores ? cache.put(call.key, call.info, outcome.answer, detail) : cache.transient(call.info, outcome.answer, detail);
				} catch {
					// An answer that passed the shape check but can't be kept (over the limit of one entry) is a fault: the queries get a failure.
					if (!call.isolated) stats.fault++;
					faulted = true;
					outcome = { why: { code: null, error: null, message: null } };
				}
			}
			// the list of what was asked can pass the size limit of an entry, so this can throw too
			if (entry === null && stores && !outcome.closing && kept) cache.fail(call.key, call.info, outcome.why.error, detail);
		} catch {
			entry = null;
			if (!call.isolated && !faulted) stats.fault++;
			// only `fail` above can have thrown, so this is one to keep. It is still remembered, with an empty `asked` list ("asked too much") that can't pass the size limit again
			if (stores && !outcome.closing && outcome.why !== undefined) {
				try {
					cache.fail(call.key, call.info, outcome.why.error, { ...detail, asked: [] });
				} catch {
					// nothing more can be done: the queries below still get their result, and the next query asks again at once
				}
			}
		}
		deliver(call, outcome, entry);
	}

	/**
	 * The end of a refresh while its entry is still fresh. A new answer the cache would keep replaces the
	 * entry. Anything else (a failure, an answer without a lifetime or too large, a call that asked too much) leaves the entry
	 * as it is, not to be asked again for a while.
	 * @returns {object | null} the entry for the queries that wait, when there is one
	 */
	function renew(call, outcome, detail, stores, placed) {
		let broken = false;
		try {
			if (stores && outcome.answer !== undefined && cache.keeps(call.key, call.info, outcome.answer, detail)) return cache.put(call.key, call.info, outcome.answer, detail);
		} catch {
			stats.fault++;
			broken = true;
		}
		try {
			// a call that was replaced or flushed says nothing about the entry there is now
			if (placed) cache.defer(call.key);
			if (placed || outcome.answer === undefined) stats.prefetch.failed++;
			return outcome.answer !== undefined && !broken && call.waiters.size > 0 ? cache.transient(call.info, outcome.answer, detail) : null;
		} catch (error) {
			// too large to hand on is no mistake of ours
			if (error?.code !== "too-big") stats.fault++;
			return null;
		}
	}

	/** Give every query that waits for a call what the call ended with. */
	function deliver(call, outcome, entry) {
		const waiters = [...call.waiters];
		call.waiters.clear();
		for (const waiter of waiters) {
			if (outcome.closing) settle(waiter, failed(null, "closed"));
			else settle(waiter, entry !== null ? ok(entry) : answerFor(waiter, outcome.why, call.zones));
		}
	}

	/** What a waiter gets when the call has no good entry: its failure, and a failure of `failure` itself is no reason to leave it waiting. */
	function answerFor(waiter, why, zones) {
		try {
			return failure(waiter, why, zones);
		} catch {
			return failed(why.error, "failed", { code: why.code, message: why.message, zones });
		}
	}

	function onAnswer(call, answer) {
		if (call.done) return;
		if (!wellFormed(answer, call.info, cache.followsNone)) {
			// a lookup raises no counter (section 12.3)
			if (!call.isolated) stats.fault++;
			finish(call, { why: { code: null, error: null, message: null }, faulted: true });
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
		const why = readRejection(err);
		// a resolver that fails says why. A refresh may end with nobody looking, so a throw that says nothing is counted here
		if (call.refresh && why.code === null) stats.fault++;
		finish(call, { why });
	}

	/** Note a call of `address` that gave something but null (clause 1). The same host and `from` are noted once. */
	function note(call, host, from, result) {
		if (call.done || call.overflow) return;
		const said = cache.said(result);
		if (said === null) return;
		const id = `${host}\n${from === null || from === undefined ? "" : JSON.stringify(copyFrom(from))}`;
		if (call.asked.has(id)) return;
		if (call.asked.size >= ASKED_LIMIT) {
			call.overflow = true;
			call.asked.clear();
			return;
		}
		call.asked.set(id, { host, from: copyFrom(from), said });
	}

	function startCall(args, isolated, counted, refresh = false) {
		const { key, question, route, client, stop, address, dnssec, strict, zones } = args;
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
		const call = {
			key,
			info,
			isolated,
			refresh,
			strict,
			zones,
			address,
			stop,
			starter: counted,
			controller,
			waiters: new Set(),
			asked: new Map(),
			overflow: false,
			born: cache.era(),
			place: false,
			timer: null,
			done: false
		};
		// the call's own deadline is a failure, and ends the call (section 8.2)
		const timeout = { why: { code: "timeout", error: { code: 22 }, message: null }, abort: true };
		const begun = clock.now();
		const deadline = begun + current.pending.deadline;
		call.timer = timers.set(() => finish(call, timeout), deadline - begun);
		if (isolated) isolatedCalls.add(call);
		else {
			const before = calls.get(key);
			if (before !== undefined) before.place = false;
			calls.set(key, call);
			call.place = true;
			(refresh ? refreshes : open).add(call);
			tally(refresh ? refreshPerAddress : openPerAddress, call.starter, 1);
		}
		// what the resolver asks of our zones is noted, whatever the starter's `address` says
		const noted = typeof address === "function" ? (host, from) => {
			const result = address(host, from);
			note(call, host, from, result);
			return result;
		} : address;
		let promise;
		try {
			promise = Promise.resolve(
				resolve(question, {
					view: client.view,
					route: route ?? null,
					dnssec: { wanted: Boolean(dnssec?.wanted), unchecked: Boolean(dnssec?.unchecked) },
					stop,
					address: noted,
					lan: info.lan,
					deadline,
					// of a joined call, the address of the one who started it
					asker: client.address ?? null,
					fresh: refresh,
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
	 * Ask for an answer the cache doesn't hold. Never rejects, except with a `TypeError` for a missing `strict`, `dnssec` or
	 * `zones`: a mistake in the code, and guessing would put an answer under the wrong key.
	 *
	 * Resolves to one of:
	 * - `{ status: "ok", entry }`: a good answer, from the call or one the query joined, or a fresh one the cache has
	 * - `{ status: "stale", entry, error, reason }`: the expired copy, in the place of a failure (section 8.3)
	 * - `{ status: "failed", error, reason, code, message, cached, zones }`: SERVFAIL; `error` is the extended error or null. `zones` is
	 *   the zones index the failed call began with, or null when the failure has none (a limit, the deadline, closed). A failure that
	 *   is found again in the cache (`reason: "stored"`) carries the index of the query that found it: `cache.lookup` has just checked
	 *   what `address` told the failed call against that query's own zones, so for those lines it is as good for them as a call that
	 *   began under them. (A failure keeps no record of `stop`.) A caller that counts a failure only when `zones` is the index of now
	 *   (a null `zones` counts as the index of now) therefore counts a stored one, and asks again for a failure that a call began under older zones gave.
	 * - `{ status: "busy" }`: 20 lookups are waiting already. It is its own status, not a failure, because the caller
	 *   (`lookup`) has to tell "the resolver is saturated" from "the resolver failed" and a failure would be cached
	 *
	 * The stale error is 3 ("Stale Answer"), or 19 ("Stale NXDOMAIN Answer") when the expired entry is an NXDOMAIN, as
	 * RFC 8914 names them; a caller that overrides it (section 6.8) does so on the result. A timeout is 22, unreachable 23
	 * and bogus 6, the RFC 8914 codes for those causes; 22 also when the query's own deadline comes while its call runs.
	 *
	 * A call is owned by the query that starts it: `stop` and `address` of a joined call are the starter's, which is sound
	 * because the key carries the view, the LAN flag and the route that decide what they return, and because a query joins
	 * only a call that has the same `strict`. The `stop` goes to the cache with the `address`: an answer cut at a zone of ours
	 * holds only while it still says yes. The cache keeps no zones index of the call (only a weak reference), and the result of a
	 * failed call carries the index it began with, never the call. The resolver is given the caller's own `stop` and a wrapper of
	 * its `address`: a resolver that keeps them after the call keeps what they close over.
	 *
	 * The zones can still differ: an ordinary edit gives a new index and leaves
	 * `strict` as it is. So the caller must ask `cache.check` with its own zones after EVERY `fetch`, before it uses the
	 * entry. `dnssec` and the client fields are not part of the first signature of 8.2 and belong there: the call needs the
	 * DO and CD bits, and the limits need the client's address and whether it is internal.
	 * @param {object} args
	 * @param {string} args.key - the cache key (section 8.1)
	 * @param {{ name: string, type: number, class: number }} args.question - the name folded
	 * @param {object | null} args.route - the route of section 3.3, or null
	 * @param {{ view: string, isLan: boolean, internal: boolean, address: string }} args.client
	 * @param {number} args.strict - the zones' `strict` counter the query runs under; required
	 * @param {object} args.zones - the zones index the query runs under: whatever `cache.check` compares by identity; required
	 * @param {{ wanted: boolean, unchecked: boolean }} args.dnssec - the DO and CD bits; required
	 * @param {number} args.deadline - when the query gives up, on the clock; one deadline for the whole query
	 * @param {Function} args.stop - section 3.3
	 * @param {Function} args.address - section 3.3, made from the same zones
	 * @param {boolean} [args.isolated] - a call for `lookup` (section 12.3)
	 * @returns {Promise<object>}
	 */
	function fetch(args) {
		const { key, client, strict, zones, dnssec } = args;
		if (typeof strict !== "number") throw new TypeError("fetch needs strict, a number");
		if (dnssec === null || typeof dnssec !== "object") throw new TypeError("fetch needs dnssec, { wanted, unchecked }");
		if (zones === null || typeof zones !== "object") throw new TypeError("fetch needs zones, the zones index of the query");
		if (closed) return Promise.resolve(failed(null, "closed"));
		if (resolve === null) return Promise.resolve(failed({ code: 14 }, "not-ready"));
		const isolated = args.isolated === true;
		const now = clock.now();
		// the first look is safe too: a throw is nothing found, and one fault for the query (F5)
		let found = null;
		let faulted = false;
		try {
			found = cache.lookup(key, { zones, address: args.address, stop: args.stop, touch: !isolated });
		} catch {
			if (!isolated) {
				faulted = true;
				stats.fault++;
			}
		}
		if (found !== null && found.state === "fresh") return Promise.resolve(ok(found.entry));
		if (found !== null && found.state === "failure") return Promise.resolve(failed(found.entry.failure.error, "stored", { zones }));
		const old = found === null ? null : found.entry;
		// a failure has just been seen for this copy: send it again, without a call (section 8.3 step 3)
		if (old !== null && !isolated && old.retry > now) return Promise.resolve(stale(old, "retry"));
		const deadline = args.deadline ?? now + current.pending.deadline;
		if (deadline <= now) return Promise.resolve(old !== null ? stale(old, "deadline") : failed(null, "deadline"));
		// an isolated call may wait for a running call, but is never joined itself. A query joins a call only with the same `strict`.
		const running = calls.get(key);
		const join = running !== undefined && running.strict === strict;
		// one key for the query, made once: every count it takes is given back under it
		let counted = "";
		if (!isolated) {
			counted = keyOf(client);
			const cap = client.internal ? current.pending.internal : current.pending.client;
			let over = waiting >= current.pending.total || (perAddress.get(counted) ?? 0) >= cap;
			// a new call has limits of its own: a call outlives the query that started it (section 21.5)
			if (!over && !join) over = open.size >= current.pending.total || (openPerAddress.get(counted) ?? 0) >= cap;
			if (over) {
				stats.pending.refused++;
				return Promise.resolve(old !== null ? stale(old, "limit") : failed(null, "limit"));
			}
		} else if (isolatedCalls.size + joiners >= ISOLATED_LIMIT) {
			return Promise.resolve({ status: "busy" });
		}
		// only whether there was a copy is kept: the waiting query holds no copy itself (section 21.6)
		const hadOld = old !== null && !isolated;
		return new Promise((done) => {
			const waiter = {
				resolve: done,
				key,
				isolated,
				counted,
				zones,
				asker: args.address,
				stop: args.stop,
				deadline,
				done: false,
				faulted,
				joined: false,
				timer: null,
				again: null,
				call: null
			};
			if (!isolated) {
				waiting++;
				stats.pending.now++;
				tally(perAddress, counted, 1);
			}
			const call = join ? running : startCall(args, isolated, counted);
			if (isolated && join) {
				waiter.joined = true;
				joiners++;
			}
			waiter.call = call;
			call.waiters.add(waiter);
			// give up at the deadline, or sooner with a stale answer to send (section 8.3 step 2). Whether there was a copy when
			// the query began sets the timer; what is sent is looked up in the cache when it fires (section 21.6)
			let wait = deadline - now;
			let early = false;
			if (hadOld && current.stale.wait < wait) {
				wait = current.stale.wait;
				early = true;
			}
			waiter.timer = timers.set(() => (early ? atWait(waiter) : atDeadline(waiter)), wait);
		});
	}

	/**
	 * Ask again for an answer the cache still has, with nobody waiting (CLDMV/digby#112). The arguments are those of `fetch` for
	 * the query that set it off, so the question goes out with that client's rights and no others. Nothing starts while any call
	 * holds the key, over the limits, or with `prefetch.enabled` off. Refreshes are counted apart from the calls of clients, so
	 * that none of a client's own queries is refused for them.
	 * @param {object} args - as `fetch` takes them, without `deadline`
	 */
	function refresh(args) {
		const { key, client } = args;
		if (closed || resolve === null || !current.prefetch.enabled || calls.has(key)) return;
		const counted = keyOf(client);
		const own = !client.internal && (refreshPerAddress.get(counted) ?? 0) >= REFRESH_CLIENT_LIMIT;
		if (own || refreshes.size >= REFRESH_LIMIT || open.size * 2 >= current.pending.total) {
			stats.prefetch.skipped++;
			return;
		}
		stats.prefetch.started++;
		startCall(args, false, counted, true);
	}

	return {
		fetch,
		refresh,

		/**
		 * The calls that match lose their place: they store nothing, still answer those who wait, and a new query starts its
		 * own. Call this before `cache.flush` with the same argument (section 21.6).
		 * @param {{ name?: string, view?: string, below?: boolean }} [what]
		 * @returns {{ displaced: number }}
		 */
		flush(what = {}) {
			const matches = cache.matcher(what);
			let displaced = 0;
			for (const call of [...calls.values()]) {
				if (!matches(call.info)) continue;
				calls.delete(call.key);
				call.place = false;
				displaced++;
			}
			return { displaced };
		},

		/** Replace the policy. It applies to the next call and the next query. */
		configure(next) {
			current = next;
		},

		/**
		 * What is open: calls in a place, every call a client started, isolated calls, lookups waiting (those and the ones that
		 * joined a client's call), queries waiting, and how many keys (`network`) have queries (`addresses`) or calls (`starters`).
		 * `refresh` has how many refreshes run and how many keys have them; `calls` counts those in a place too.
		 * @returns {{ calls: number, open: number, isolated: number, lookups: number, waiting: number, addresses: number, starters: number, refresh: { calls: number, starters: number } }}
		 */
		size() {
			return {
				calls: calls.size,
				open: open.size,
				isolated: isolatedCalls.size,
				lookups: isolatedCalls.size + joiners,
				waiting,
				addresses: perAddress.size,
				starters: openPerAddress.size,
				refresh: { calls: refreshes.size, starters: refreshPerAddress.size }
			};
		},

		/** End every call and settle every waiter. Nothing is left running, and nothing new starts. */
		close() {
			closed = true;
			const why = { code: "closed", error: null, message: null };
			for (const call of [...open, ...refreshes, ...isolatedCalls]) finish(call, { why, abort: true, closing: true });
		}
	};
}
