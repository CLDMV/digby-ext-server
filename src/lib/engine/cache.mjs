/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/cache.mjs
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
 * @fileoverview The answer cache (CLDMV/digby#13, section 8 and 21): what the resolver returned, kept per question, with the
 * lifetimes of 8.1, stale copies for 8.3, the size of 21.4, and the encoded body made on first use. Time comes only from
 * the injected clock. The order of use is a ring through the entries, so a hit relinks two entries and leaves the Map alone.
 *
 * An entry may remember what `address` told its call (`asked`, with the zones index it was last checked against, `checked`).
 * It is used only for a query whose own zones still say exactly the same: otherwise it does not exist for that query.
 * `asked` is null for a call that asked nothing, and an empty list for one that asked too much to note: that answer holds
 * only under the very zones index its call began with. An answer cut at a zone of ours (`next`) holds only while the query's
 * `stop` still says that name is ours, or under the very index it was checked against. `checked` reads as that index (null when
 * there is none or it is gone), but the entry holds it only through a `WeakRef` in `ref`: `checked` is an accessor on the entries'
 * prototype, so a spread or a clone of an entry does not copy the index, and nothing in the cache keeps a zones index alive.
 *
 * An answer the resolver marked `extend: false` (CLDMV/digby#165) is good for its own TTLs and no longer: see `mayOutlive`.
 */

import { fold, followsNone, suffixes } from "./names.mjs";

/** What an entry counts for before its records, its key and its body: the objects around them. */
const ENTRY_BASE = 900;
/** What a record counts for, with the plain numbers and the fields directly in it (section 21.4). */
const RECORD_BASE = 160;
/** What a string counts for, and the same for each of its characters. */
const STRING_BASE = 40;
const STRING_UNIT = 2;
/** What a byte array counts for, and the same when it is longer than `BYTES_SMALL` octets (they live outside the heap then). */
const BYTES_BASE = 256;
const BYTES_LARGE = 384;
const BYTES_SMALL = 64;
/** What a list counts for, and an object, and the same for each item or field in them. */
const LIST_BASE = 200;
const OBJECT_BASE = 40;
const SLOT = 16;
/** The most one entry may count, before its body (section 21.4). */
const ENTRY_LIMIT = 2_097_152;
/** Nesting deeper than this is not a record the codec makes. */
const DEPTH_LIMIT = 16;
/** The most entries one `dump` page holds. */
const DUMP_LIMIT = 500;
const DUMP_DEFAULT = 100;

/**
 * Early refresh (CLDMV/digby#112). An entry is due when it has been used `POPULAR` times since it was stored, its life was at
 * least `WORTH` milliseconds, and no more than a tenth of it, or `LAST` milliseconds, is left.
 */
const POPULAR = 3;
const WORTH = 10_000;
const LAST = 5_000;

/** What `dump` shows for a record that can't be written out: a comment, as in a zone file. */
const UNWRITTEN = "; a record that can't be written out";

const TYPE_CNAME = 5;
const TYPE_SOA = 6;
const TYPE_ANY = 255;

/**
 * The cache key of a question (section 8.1): `view|lan|route|dnssec|unchecked|type|name`, the route being its id or empty.
 * @param {{ view: string, lan: boolean, route?: string | null, dnssec: boolean, unchecked: boolean, type: number, name: string }} parts
 * @returns {string}
 */
export function cacheKey({ view, lan, route, dnssec, unchecked, type, name }) {
	return `${view}|${lan ? 1 : 0}|${route ?? ""}|${dnssec ? 1 : 0}|${unchecked ? 1 : 0}|${type}|${name}`;
}

const NO_CONTEXT = Object.freeze({});

/**
 * What every entry shares: `checked` gives back the zones index the entry was last checked against (null when there is none or it is
 * gone), and setting it makes a new `WeakRef` only when the index really changed.
 */
const ENTRY = {
	get checked() {
		return this.ref === null ? null : (this.ref.deref() ?? null);
	},
	set checked(zones) {
		if (zones === this.checked) return;
		this.ref = weak(zones);
	}
};

/**
 * A weak reference to a zones index, or null when there is none. Nothing the cache keeps may hold an index alive.
 * @param {unknown} zones
 * @returns {WeakRef<object> | null}
 */
function weak(zones) {
	return zones !== null && typeof zones === "object" ? new WeakRef(zones) : null;
}

/**
 * What a result of `address(host, from)` says, as one string, or null for no help (section 3.3): the addresses sorted and
 * joined, `route:` and the route's id, or an empty string for `{ addresses: [] }`.
 * @param {{ addresses?: string[], route?: { id: string } } | null | undefined} result
 * @returns {string | null}
 */
function saidOf(result) {
	if (result === null || result === undefined) return null;
	if (result.route !== undefined && result.route !== null) return `route:${result.route.id}`;
	return Array.isArray(result.addresses) ? [...result.addresses].sort().join(",") : "";
}

/** The error thrown for an answer that counts over the limit of one entry. */
function tooBig() {
	return Object.assign(new Error("answer is too large to keep"), { code: "too-big" });
}

/**
 * Add what a value holds to the sum, besides its slot: a string, a byte array, a list or an object, all of them the way
 * section 21.4 and clause 9 count. The walk stops with an error as soon as the sum passes the limit.
 * @param {unknown} value
 * @param {{ sum: number, limit: number }} state
 * @param {number} depth
 */
function member(value, state, depth) {
	if (typeof value === "string") state.sum += STRING_BASE + STRING_UNIT * value.length;
	else if (value === null || typeof value !== "object") return;
	else if (ArrayBuffer.isView(value)) state.sum += (value.byteLength > BYTES_SMALL ? BYTES_LARGE : BYTES_BASE) + value.byteLength;
	else if (Array.isArray(value)) {
		state.sum += LIST_BASE + SLOT * value.length;
		if (state.sum > state.limit || depth > DEPTH_LIMIT) throw tooBig();
		for (const item of value) member(item, state, depth + 1);
	} else {
		const keys = Object.keys(value);
		state.sum += OBJECT_BASE + SLOT * keys.length;
		if (state.sum > state.limit || depth > DEPTH_LIMIT) throw tooBig();
		for (const key of keys) member(value[key], state, depth + 1);
	}
	if (state.sum > state.limit) throw tooBig();
}

/**
 * Add what one record counts for. `data` itself is part of the fixed amount, and so are the plain numbers in it.
 * @param {object} record
 * @param {{ sum: number, limit: number }} state
 */
function weighRecord(record, state) {
	state.sum += RECORD_BASE;
	for (const key of Object.keys(record)) {
		const value = record[key];
		if (key === "data" && value !== null && typeof value === "object" && !Array.isArray(value) && !ArrayBuffer.isView(value)) {
			for (const field of Object.keys(value)) member(value[field], state, 1);
		} else member(value, state, 1);
	}
	if (state.sum > state.limit) throw tooBig();
}

/**
 * What an entry counts for before its body (section 21.4): the objects around it, twice the key, every record of the answer
 * and the `asked` list. Throws when that is over the limit of one entry.
 * @param {string} key
 * @param {object | null} answer
 * @param {object[] | null} asked
 * @returns {number}
 */
function weigh(key, answer, asked) {
	const state = { sum: ENTRY_BASE + 2 * key.length, limit: ENTRY_LIMIT };
	if (answer !== null) {
		for (const record of answer.answers) weighRecord(record, state);
		for (const record of answer.authorities) weighRecord(record, state);
	}
	if (asked !== null) member(asked, state, 0);
	return state.sum;
}

/** The end of an empty ring: it points at itself both ways. */
function makeRing() {
	const end = { before: null, after: null };
	end.before = end;
	end.after = end;
	return end;
}

/** Take an entry out of its ring. */
function unlink(entry) {
	entry.before.after = entry.after;
	entry.after.before = entry.before;
}

/** Put an entry just before the end of the ring: the newest. */
function append(end, entry) {
	entry.before = end.before;
	entry.after = end;
	end.before.after = entry;
	end.before = entry;
}

/**
 * The folded CNAME targets of an answer, in order. A CNAME or ANY question is about the record itself, so nothing is followed.
 * @param {object} answer
 * @param {{ type: number }} info
 * @returns {string[]}
 */
function targetsOf(answer, info) {
	if (followsNone(info.type)) return [];
	const out = [];
	for (const record of answer.answers) if (record.type === TYPE_CNAME) out.push(fold(record.data.target));
	return out;
}

/**
 * May an answer be kept or served beyond its TTL (CLDMV/digby#165)? Only a resolver's answer with `extend: false` may not; the field
 * is there only then. Such an answer is not raised to `cache.ttl.min`, is never served stale, is never refreshed early, and takes
 * the place of no good answer that can still be used. Whatever would lengthen an answer's life asks here, and nothing else reads the field.
 * @param {object} answer
 * @returns {boolean}
 */
const mayOutlive = (answer) => answer.extend !== false;

/** The lowest TTL in a list of records, or null when it is empty. */
function lowest(records) {
	let low = null;
	for (const record of records) if (low === null || record.ttl < low) low = record.ttl;
	return low;
}

/**
 * Does an answer say that the name or the type does not exist (NXDOMAIN, or NODATA: no record of the type asked and
 * nothing to follow)?
 * @param {object} answer
 * @param {{ type: number }} info
 * @returns {boolean}
 */
function isNegative(answer, info) {
	if (answer.rcode === 3) return true;
	if (answer.rcode !== 0 || (answer.next ?? null) !== null) return false;
	return info.type === TYPE_ANY ? answer.answers.length === 0 : !answer.answers.some((record) => record.type === info.type);
}

/**
 * How many seconds an answer may be kept (section 8.1), or null when it is not cached at all.
 * @param {object} answer
 * @param {{ type: number }} info
 * @param {object} policy
 * @returns {number | null}
 */
function lifetimeOf(answer, info, policy) {
	const { cache } = policy;
	let ttl;
	if (!isNegative(answer, info)) {
		const low = lowest([...answer.answers, ...answer.authorities]);
		if (low === null) return null;
		ttl = Math.min(low, cache.ttl.max);
		if (mayOutlive(answer)) ttl = Math.max(cache.ttl.min, ttl);
	} else {
		// RFC 2308 section 5: a negative answer without a SOA is not cached
		const soa = answer.authorities.find((record) => record.type === TYPE_SOA);
		if (soa === undefined) return null;
		// nothing is kept longer than cache.ttl.max, a "no" included: its SOA would go out with 0 for the rest of the time
		ttl = Math.min(soa.ttl, soa.data.minimum, cache.negative.max, cache.ttl.max);
		const cname = lowest(answer.answers.filter((record) => record.type === TYPE_CNAME));
		if (cname !== null) ttl = Math.min(ttl, cname);
		// a "no" lives by its SOA; one that may not be extended ends with the first of its records
		if (!mayOutlive(answer)) ttl = Math.min(ttl, lowest([...answer.answers, ...answer.authorities]));
	}
	return Number.isFinite(ttl) ? ttl : null;
}

/**
 * The answer as it is kept: no TTL in it is above `cache.ttl.max`, and no "no" outlives its entry. The records that change are new
 * objects, the resolver's own are left as they were; an answer with nothing to lower comes back as it is.
 *
 * `cache.ttl.max` (CLDMV/digby#95): every record above it goes out with it, in both sections, whatever the answer is. A record
 * below it keeps its own TTL, above the entry's lifetime too, and `cache.ttl.min` never raises a TTL that is sent.
 *
 * A negative answer (CLDMV/digby#79): a client keeps a "no" for the smaller of the SOA's TTL and its MINIMUM (RFC 2308 section 5),
 * and ageing lowers only the TTL. So no record of its authority section keeps a TTL above the entry's lifetime either; the
 * signatures and NSEC records there are lowered too (RFC 4035 section 5.3.3). The CNAMEs in front are held to `cache.ttl.max` only.
 * @param {object} answer - what the resolver returned
 * @param {{ type: number }} info
 * @param {number | null} ttl - the lifetime, from `lifetimeOf`
 * @param {number} most - `cache.ttl.max`
 * @returns {object}
 */
function capped(answer, info, ttl, most) {
	const lower = (list, max) => (list.some((record) => record.ttl > max) ? list.map((record) => (record.ttl > max ? { ...record, ttl: max } : record)) : list);
	const under = ttl !== null && isNegative(answer, info) ? Math.max(0, Math.floor(ttl)) : most;
	const answers = lower(answer.answers, most);
	const authorities = lower(answer.authorities, under);
	return answers === answer.answers && authorities === answer.authorities ? answer : { ...answer, answers, authorities };
}

/**
 * Make a cache.
 * @param {object} options
 * @param {{ now: () => number }} options.clock - the injected clock, in monotonic milliseconds
 * @param {object} options.policy - the validated policy; `cache.*` and `stale.*` are read
 * @param {{ body: Function }} options.reply - the reply makers; `body` encodes an answer and counts `oversize`
 * @param {Function} options.format - `wire.record.format`, used by `dump`
 * @param {{ fault: number }} options.stats - the engine counters; `fault` is raised for an answer that can't be encoded
 * @returns {object}
 */
export function createCache({ clock, policy, reply, format, stats }) {
	let current = policy;
	/** @type {Map<string, object>} */
	const entries = new Map();
	const ring = makeRing();
	let total = 0;
	let seq = 0;
	/** How often what was kept unchecked has been dropped: a call or an entry from before has a lower one (`lapsed`). */
	let era = 0;
	/** The `era` of the last flush with `all`: no part from before it is used, marked or not. */
	let wiped = 0;
	let closed = false;

	/** A record as a line of text. One that can't be written out must not take the page, and every page after it, with it. */
	function lineOf(record) {
		try {
			return format(record);
		} catch {
			return UNWRITTEN;
		}
	}

	function remove(entry) {
		entries.delete(entry.key);
		unlink(entry);
		entry.before = null;
		entry.after = null;
		total -= entry.size;
	}

	function trim() {
		const max = current.cache.size;
		while (total > max && ring.after !== ring) remove(ring.after);
	}

	/** An entry larger than the whole cache is not kept, rather than pushing every other entry out first. */
	const fits = (entry) => entry.size <= current.cache.size;

	/** An entry with this lifetime is worth storing. */
	const lasting = (ttl) => ttl !== null && ttl > 0 && !closed;

	function add(entry) {
		if (!fits(entry)) return;
		entries.set(entry.key, entry);
		append(ring, entry);
		total += entry.size;
		trim();
	}

	/** Whether an entry ends with its TTL whatever the policy says, now or later: a failure, a SERVFAIL body, and an answer that may not outlive it. */
	const endsAtExpiry = (entry) => entry.failure !== null || entry.oversize || !mayOutlive(entry.answer);

	/**
	 * When an entry stops being usable at all, by the policy of now (section 21.6): its expiry, or the end of the stale window
	 * for a good answer that may be stale.
	 */
	function end(entry) {
		if (endsAtExpiry(entry) || !current.stale.enabled) return entry.expires;
		return entry.expires + current.stale.window * 1000;
	}

	/**
	 * Does an entry still hold for this query? Under the very zones index it was checked against, yes, without asking anything.
	 * Otherwise an answer cut at a zone of ours (`next`) holds only while the query's `stop` still says that name is ours: with no
	 * `stop` it is not asked, and a `stop` that throws counts as no. Then, when the call asked nothing, it holds; when it asked
	 * too much to note, it holds for no other zones; else the query's own `address` is asked for each line, and the entry is good
	 * only when every answer is the same. A good entry is remembered as checked, unless `write` is false or it was cut and `stop` was not asked.
	 */
	function holds(entry, context, write) {
		const { zones, address, stop } = context;
		if (zones !== undefined && zones !== null && entry.checked === zones) return true;
		const next = (entry.answer ?? entry).next ?? null;
		const cut = next !== null && typeof stop === "function";
		if (cut) {
			let ours;
			try {
				ours = stop(next);
			} catch {
				return false;
			}
			if (!ours) return false;
		}
		if (entry.asked !== null) {
			// asked too much to note: nobody can compare it, so it holds for no other zones
			if (entry.asked.length === 0) return false;
			if (typeof address !== "function") return false;
			for (const line of entry.asked) {
				let said;
				try {
					said = saidOf(address(line.host, line.from));
				} catch {
					return false;
				}
				if (said !== line.said) return false;
			}
		} else if (!cut) return true;
		if (write && zones !== undefined && (next === null || cut)) entry.checked = zones;
		return true;
	}

	/** The encoded body of an entry (see `body`). It never throws. */
	function makeBody(entry) {
		if (entry.body !== null) return entry.body;
		const { answer, info } = entry;
		const question = { name: info.name, type: info.type, class: info.class };
		let kind = "answer";
		let owner = info.name;
		if (isNegative(answer, info)) {
			kind = answer.rcode === 3 ? "nxdomain" : "nodata";
			const soa = answer.authorities.find((record) => record.type === TYPE_SOA);
			if (soa !== undefined) owner = soa.name;
		}
		let body = null;
		let broken = false;
		try {
			body = reply.body(question, {
				rcode: answer.rcode,
				aa: false,
				ad: answer.authenticated === true,
				answers: answer.answers,
				authorities: answer.authorities,
				additionals: [],
				error: null,
				limit: { kind, name: owner },
				source: "cache"
			});
		} catch {
			broken = true;
		}
		if (body === null) {
			body = reply.body(question, {
				rcode: 2,
				aa: false,
				ad: false,
				answers: [],
				authorities: [],
				additionals: [],
				error: null,
				limit: { kind: "error", name: info.name },
				source: "cache"
			});
			entry.oversize = true;
			if (broken) {
				// section 21.7 point 4: an answer the codec can't encode is a fault, and is asked for again after cache.failure
				stats.fault++;
				entry.expires = Math.min(entry.expires, clock.now() + current.cache.failure * 1000);
			}
		}
		entry.body = body;
		if (entries.get(entry.key) === entry) {
			total -= entry.size;
			entry.size = entry.base + body.bytes.length;
			total += entry.size;
			if (entry.size > current.cache.size) remove(entry);
			else trim();
		} else entry.size = entry.base + body.bytes.length;
		return body;
	}

	function find(key, touch, context) {
		if (closed) return null;
		const entry = entries.get(key);
		if (entry === undefined) return null;
		const now = clock.now();
		// what ends with its TTL can't come back by a change of policy: let it go. Any other good answer may, so it stays.
		if (now >= entry.expires && endsAtExpiry(entry)) {
			if (touch) remove(entry);
			return null;
		}
		if (now >= end(entry)) return null;
		if (!holds(entry, context, touch)) return null;
		if (touch) {
			unlink(entry);
			append(ring, entry);
		}
		return entry;
	}

	/** See `matcher` in the object below. */
	function matcher({ name, view, below, unchecked } = {}) {
		const wanted = name === undefined ? null : fold(name);
		const left = typeof unchecked === "string" ? fold(unchecked) : null;
		const listed = (each) => left === null || fold(each) === left;
		return (info, answer) => {
			// an answer is matched by its list; a running call has none yet and a failure (null) names nobody, so they always are
			if (unchecked !== undefined && answer !== undefined && answer !== null && answer?.unchecked?.some(listed) !== true) return false;
			if (view !== undefined && info.view !== view) return false;
			if (wanted === null) return true;
			const own = fold(info.name);
			if (own === wanted) return true;
			if (below !== true) return false;
			if (wanted === ".") return true;
			for (const start of suffixes(own)) if (own.slice(start) === wanted) return true;
			return false;
		};
	}

	function makeEntry(key, info, answer, now, ttl, failure, extra) {
		const asked = extra?.asked ?? null;
		const base = weigh(key, answer, asked);
		const entry = Object.assign(Object.create(ENTRY), {
			key,
			info,
			answer,
			targets: answer === null ? [] : targetsOf(answer, info),
			last: null,
			stored: now,
			born: extra?.born ?? era,
			expires: now + ttl * 1000,
			retry: 0,
			body: null,
			base,
			size: base,
			failure,
			oversize: false,
			asked,
			ref: weak(extra?.zones),
			seq: ++seq,
			// for early refresh: the questions answered from it, and the time before which it isn't asked again
			hits: 0,
			deferred: 0,
			before: null,
			after: null
		});
		entry.last = entry.targets.length > 0 ? entry.targets[entry.targets.length - 1] : fold(info.name);
		return entry;
	}

	/**
	 * An answer as the entry it would be, with its lifetime. Throws for an answer that counts over the limit of one entry.
	 */
	function entryFor(key, info, answer, call) {
		const now = clock.now();
		const ttl = lifetimeOf(answer, info, current);
		return { ttl, entry: makeEntry(key, info, capped(answer, info, ttl, current.cache.ttl.max), now, ttl ?? 0, null, call) };
	}

	/** The good entry under the key that has not expired, whoever it holds for, or null. Nothing is marked. */
	function unexpired(key) {
		const entry = entries.get(key);
		return entry === undefined || entry.failure !== null || clock.now() >= entry.expires ? null : entry;
	}

	/**
	 * Whether what is kept under the key stays although this answer came: a good answer that has not run out and that still holds
	 * for the zones of the call gives way to none that may not be extended. One that no longer holds is used for nobody, and would
	 * only send every question outside until it runs out.
	 */
	function stays(key, answer, call) {
		if (mayOutlive(answer)) return false;
		const old = unexpired(key);
		return old !== null && !old.oversize && holds(old, call ?? NO_CONTEXT, false);
	}

	return {
		/**
		 * A good entry that has not expired and that holds for the query, or null. Marks it as just used unless `touch` is false.
		 * @param {string} key
		 * @param {{ zones?: object, address?: Function, stop?: Function, touch?: boolean }} [query] - the query's own zones index, `address` and `stop`
		 * @returns {object | null}
		 */
		fresh(key, { zones, address, stop, touch = true } = NO_CONTEXT) {
			if (closed) return null;
			const entry = unexpired(key);
			if (entry === null) return null;
			if (!holds(entry, { zones, address, stop }, touch)) return null;
			if (touch) {
				unlink(entry);
				append(ring, entry);
			}
			return entry;
		},

		/**
		 * What is kept under a key and holds for the query: `fresh`, a stored `failure` that has not expired, or `stale` (a good
		 * entry past its lifetime and inside the window of the policy of now). An entry that doesn't hold for the query is
		 * absent: not fresh, not stale, not as a failure, and not for its retry time. A use (`touch` true) marks the entry as just
		 * used, remembers the zones it was checked against, and first makes the body of an expired one, since an answer that is
		 * too large or can't be encoded turns out there and is not kept as stale (section 7.3). A peek (`touch` false) marks
		 * nothing, writes nothing, makes nothing and counts nothing.
		 * @param {string} key
		 * @param {{ zones?: object, address?: Function, stop?: Function, touch?: boolean }} [query]
		 * @returns {{ state: "fresh" | "failure" | "stale", entry: object } | null}
		 */
		lookup(key, { zones, address, stop, touch = true } = NO_CONTEXT) {
			const entry = find(key, touch, { zones, address, stop });
			if (entry === null) return null;
			if (clock.now() < entry.expires) return { state: entry.failure === null ? "fresh" : "failure", entry };
			// the clock has moved on since `find` looked: what ends with its TTL is not stale a moment later either
			if (endsAtExpiry(entry)) return null;
			if (touch && entry.body === null) {
				makeBody(entry);
				if (clock.now() >= end(entry)) {
					if (entries.get(entry.key) === entry) remove(entry);
					return null;
				}
			}
			return { state: "stale", entry };
		},

		/**
		 * Does an entry still hold for a query with these zones, this `address` and this `stop`? For the engine, after a wait, for the
		 * parts of a chain it holds. A good entry is remembered as checked against the zones.
		 * @param {object} entry
		 * @param {{ zones?: object, address?: Function, stop?: Function }} query
		 * @returns {boolean}
		 */
		check(entry, { zones, address, stop }) {
			return holds(entry, { zones, address, stop }, true);
		},

		/**
		 * What `address(host, from)` said, as the string an entry's `asked` line keeps: null when it gave no help.
		 * @param {object | null | undefined} result
		 * @returns {string | null}
		 */
		said: saidOf,

		/** Whether a question of this type follows no chain (names.mjs), for `miss.mjs`, which imports nothing. */
		followsNone,

		/**
		 * Keep a resolver answer under the lifetimes of 8.1. An answer with no lifetime is not kept, but its entry comes
		 * back for the queries that waited for it. An older entry under the key goes either way, unless the answer counts over
		 * the limit of one entry, when this throws and the older entry stays, or unless the answer may not be extended and the
		 * older one is good, has not run out and holds for the call's zones: then the older one stays, and the new entry is only handed back. The entry holds
		 * the answer as `capped` leaves it.
		 * @param {string} key
		 * @param {object} info - `{ name, type, class, view, lan, route, dnssec, unchecked }`
		 * @param {object} answer - what the resolver returned
		 * @param {{ asked?: object[] | null, zones?: object | null, address?: Function, stop?: Function }} [call] - what `address` told the call, and the starter's own
		 * @returns {object} the entry
		 */
		put(key, info, answer, call) {
			// made first, so an answer that can't be kept leaves the older entry as it was
			const { ttl, entry } = entryFor(key, info, answer, call);
			if (stays(key, answer, call)) return entry;
			const old = entries.get(key);
			if (old !== undefined) remove(old);
			if (lasting(ttl)) add(entry);
			return entry;
		},

		/**
		 * Would `put` store this answer? Not one without a lifetime, nor one over the size of an entry or of the whole cache, nor
		 * one that may not be extended while a good answer can still be used (`stays`). Nothing is changed. The parameters are those of `put`.
		 */
		keeps(key, info, answer, call) {
			try {
				const { ttl, entry } = entryFor(key, info, answer, call);
				return lasting(ttl) && fits(entry) && !stays(key, answer, call);
			} catch (error) {
				if (error.code === "too-big") return false;
				throw error;
			}
		},

		/** Whether a good answer that has not expired is kept under the key, whoever it holds for. Nothing is marked. */
		live: (key) => unexpired(key) !== null,

		/**
		 * A client's question was answered from the good entry under the key: is it due to be asked again (CLDMV/digby#112)? It
		 * has to be popular, to have little of its life left, to say more than that the name or type does not exist, to be one
		 * that may be extended, and not to have failed a refresh within `stale.retry`.
		 * @param {string} key
		 * @param {boolean} count - whether this use counts; false for a question that was counted before
		 * @returns {boolean}
		 */
		hit(key, count) {
			const entry = unexpired(key);
			if (entry === null) return false;
			if (count) entry.hits++;
			const now = clock.now();
			const life = entry.expires - entry.stored;
			if (entry.hits < POPULAR || life < WORTH || entry.expires - now > Math.max(life / 10, LAST) || now < entry.deferred) return false;
			return mayOutlive(entry.answer) && entry.answer.rcode === 0 && !isNegative(entry.answer, entry.info);
		},

		/** A refresh of the entry under the key brought nothing to keep: leave it alone for `stale.retry`. */
		defer(key) {
			const entry = entries.get(key);
			if (entry !== undefined && entry.failure === null) entry.deferred = clock.now() + current.stale.retry;
		},

		/**
		 * An entry for an answer that is not kept: what a `lookup` call gets, and what the queries of a call that lost its place
		 * get. It has the lifetime the answer would have, and no place in the cache. Throws like `put` for an answer over the limit.
		 * @param {object} info
		 * @param {object} answer
		 * @param {{ asked?: object[] | null, zones?: object | null }} [call]
		 * @returns {object}
		 */
		transient(info, answer, call) {
			const ttl = lifetimeOf(answer, info, current);
			return makeEntry("", info, capped(answer, info, ttl, current.cache.ttl.max), clock.now(), ttl ?? 0, null, call);
		},

		/**
		 * Record a failure for a key (section 8.1). An older good entry that can still be served stale and that holds for the
		 * starter's zones is kept, and only starts its `stale.retry` time; anything else, an entry that doesn't hold included, is
		 * replaced by a failure entry for `cache.failure` seconds, with no retry time.
		 * @param {string} key
		 * @param {object} info
		 * @param {{ code: number } | null} error - the extended error to send again while the failure is remembered
		 * @param {{ asked?: object[] | null, zones?: object | null, address?: Function, stop?: Function }} [call] - the starter's own
		 * @returns {object} the entry that now stands for the key
		 */
		fail(key, info, error, call) {
			const now = clock.now();
			const old = entries.get(key);
			if (old !== undefined && old.failure === null && now < end(old) && holds(old, { zones: call?.zones, address: call?.address, stop: call?.stop }, true)) {
				if (now >= old.expires) old.retry = now + current.stale.retry;
				return old;
			}
			if (old !== undefined) remove(old);
			const entry = makeEntry(key, info, null, now, current.cache.failure, { error }, call);
			if (!closed) add(entry);
			return entry;
		},

		/**
		 * The encoded body of an entry, made on first use from its `answer` alone. An answer that is too large becomes a
		 * SERVFAIL body, which stays until the entry expires and is not kept as stale (section 7.3); so does one that can't be
		 * encoded, which is also a `fault` and expires after `cache.failure` seconds at the latest. It never throws.
		 * @param {object} entry
		 * @returns {object} the body
		 */
		body: makeBody,

		/**
		 * The test `flush` uses, as a function of an entry's `info`: nothing given matches everything, `below` matches the name
		 * and everything under it, by labels (a dot after an odd number of backslashes doesn't end one). `miss.flush` uses the
		 * same function for the calls that are running.
		 * @param {{ name?: string, view?: string, below?: boolean }} [what]
		 * @returns {(info: { name: string, view: string }) => boolean}
		 */
		matcher,

		/** The number a call takes when it starts, for `lapsed`. */
		era: () => era,

		/**
		 * Was this part asked for before a flush by `unchecked`, and was a check left out for it? Then no query uses it any more,
		 * one that has held it since before the flush neither. The same for every part from before a flush with `all`.
		 * @param {{ born: number, unchecked?: string[] }} part
		 */
		lapsed: (part) => part.born < wiped || (part.born < era && part.unchecked !== undefined),

		/**
		 * Empty the cache, or take out what matches. Nothing given empties it; `below` takes everything under the name.
		 * Call `miss.flush` with the same argument first. `all` also takes the parts that waiting queries hold, see `lapsed`.
		 * @param {{ name?: string, view?: string, below?: boolean, all?: boolean }} [what]
		 * @returns {{ removed: number }}
		 */
		flush(what = {}) {
			const matches = matcher(what);
			if (what.unchecked !== undefined) era++;
			if (what.all === true) wiped = ++era;
			let removed = 0;
			for (const entry of [...entries.values()]) {
				if (!matches(entry.info, entry.answer)) continue;
				remove(entry);
				removed++;
			}
			return { removed };
		},

		/**
		 * One page of what is kept, in the order the entries were stored.
		 * @param {{ after?: number, limit?: number }} [page] - `after` is the `next` of the page before
		 * @returns {{ entries: object[], next: number | null }}
		 */
		dump({ after = 0, limit = DUMP_DEFAULT } = {}) {
			const size = Number.isInteger(limit) ? Math.min(Math.max(1, limit), DUMP_LIMIT) : DUMP_DEFAULT;
			const now = clock.now();
			const out = [];
			let last = after;
			let next = null;
			for (const entry of entries.values()) {
				if (entry.seq <= after || now >= end(entry)) continue;
				if (out.length === size) {
					next = last;
					break;
				}
				const answer = entry.answer;
				out.push({
					name: entry.info.name,
					type: entry.info.type,
					view: entry.info.view,
					lan: entry.info.lan,
					route: entry.info.route ?? null,
					rcode: answer === null ? 2 : answer.rcode,
					remaining: Math.max(0, Math.ceil((entry.expires - now) / 1000)),
					stale: now >= entry.expires,
					next: answer === null ? null : (answer.next ?? null),
					records: answer === null ? [] : [...answer.answers, ...answer.authorities].map(lineOf)
				});
				last = entry.seq;
			}
			return { entries: out, next };
		},

		/** @returns {{ entries: number, size: number }} */
		size() {
			return { entries: entries.size, size: total };
		},

		/** Replace the policy. A smaller cache evicts at once; the stale settings apply to what is kept already. */
		configure(next) {
			current = next;
			trim();
		},

		/** Let every entry go. Nothing is stored afterwards. */
		close() {
			closed = true;
			entries.clear();
			ring.before = ring;
			ring.after = ring;
			total = 0;
		}
	};
}
