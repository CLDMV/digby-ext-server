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
 * @fileoverview The answer cache (CLDMV/digby#13, section 8): what the resolver returned, kept per question, with the
 * lifetimes of 8.1, stale copies for 8.3, the size of 8.4, and the encoded body made on first use. Time comes only from
 * the injected clock. The order of use is a ring through the entries, so a hit relinks two entries and leaves the Map alone.
 */

/** What an entry counts for before its records and its key: the objects around them. */
const ENTRY_BASE = 900;
/** What each record of `answer` counts for. */
const ENTRY_RECORD = 200;
/** The most entries one `dump` page holds. */
const DUMP_LIMIT = 500;
const DUMP_DEFAULT = 100;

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

/**
 * Fold a name to lower case. Names from the codec are plain ASCII.
 * @param {string} name
 * @returns {string}
 */
function fold(name) {
	return name.toLowerCase();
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
	if (info.type === TYPE_CNAME || info.type === TYPE_ANY) return [];
	const out = [];
	for (const record of answer.answers) if (record.type === TYPE_CNAME) out.push(fold(record.data.target));
	return out;
}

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
		ttl = Math.max(cache.ttl.min, Math.min(low, cache.ttl.max));
	} else {
		// RFC 2308 section 5: a negative answer without a SOA is not cached
		const soa = answer.authorities.find((record) => record.type === TYPE_SOA);
		if (soa === undefined) return null;
		ttl = Math.min(soa.ttl, soa.data.minimum, cache.negative.max);
		const cname = lowest(answer.answers.filter((record) => record.type === TYPE_CNAME));
		if (cname !== null) ttl = Math.min(ttl, cname);
	}
	return Number.isFinite(ttl) ? ttl : null;
}

/**
 * Make a cache.
 * @param {object} options
 * @param {{ now: () => number }} options.clock - the injected clock, in monotonic milliseconds
 * @param {object} options.policy - the validated policy; `cache.*` and `stale.*` are read
 * @param {{ body: Function }} options.reply - the reply makers; `body` encodes an answer and counts `oversize`
 * @param {Function} options.format - `wire.record.format`, used by `dump`
 * @returns {object}
 */
export function createCache({ clock, policy, reply, format }) {
	let current = policy;
	/** @type {Map<string, object>} */
	const entries = new Map();
	const ring = makeRing();
	let total = 0;
	let seq = 0;
	let closed = false;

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

	function add(entry) {
		// an entry larger than the whole cache is not kept, rather than pushing every other entry out first
		if (entry.size > current.cache.size) return;
		entries.set(entry.key, entry);
		append(ring, entry);
		total += entry.size;
		trim();
	}

	/** An entry's weight (section 8.4). */
	function weigh(entry) {
		const { answer } = entry;
		const records = answer === null ? 0 : answer.answers.length + answer.authorities.length;
		return ENTRY_BASE + ENTRY_RECORD * records + 2 * entry.key.length + (entry.body === null ? 0 : entry.body.bytes.length);
	}

	/** Is this entry still worth keeping, at `now`: unexpired, or a good one inside its stale window? */
	function alive(entry, now) {
		return now < entry.stale;
	}

	/** The encoded body of an entry (see `body`). */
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
		let body = reply.body(question, {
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
			entry.stale = entry.expires;
		}
		entry.body = body;
		if (entries.get(entry.key) === entry) {
			total -= entry.size;
			entry.size = weigh(entry);
			total += entry.size;
			if (entry.size > current.cache.size) remove(entry);
			else trim();
		}
		return body;
	}

	function find(key, touch) {
		if (closed) return null;
		const entry = entries.get(key);
		if (entry === undefined) return null;
		const now = clock.now();
		if (!alive(entry, now)) {
			remove(entry);
			return null;
		}
		if (touch) {
			unlink(entry);
			append(ring, entry);
		}
		return entry;
	}

	function makeEntry(key, info, answer, now, ttl, failure) {
		const stale = answer !== null && current.stale.enabled ? now + ttl * 1000 + current.stale.window * 1000 : now + ttl * 1000;
		const entry = {
			key,
			info,
			answer,
			targets: answer === null ? [] : targetsOf(answer, info),
			last: null,
			stored: now,
			expires: now + ttl * 1000,
			stale,
			retry: 0,
			body: null,
			size: 0,
			failure,
			oversize: false,
			seq: ++seq,
			before: null,
			after: null
		};
		entry.last = entry.targets.length > 0 ? entry.targets[entry.targets.length - 1] : fold(info.name);
		entry.size = weigh(entry);
		return entry;
	}

	return {
		/**
		 * A good entry that has not expired, or null. Marks it as just used unless `touch` is false.
		 * @param {string} key
		 * @param {boolean} [touch]
		 * @returns {object | null}
		 */
		fresh(key, touch = true) {
			if (closed) return null;
			const entry = entries.get(key);
			if (entry === undefined || entry.failure !== null || clock.now() >= entry.expires) return null;
			if (touch) {
				unlink(entry);
				append(ring, entry);
			}
			return entry;
		},

		/**
		 * What is kept under a key: `fresh`, a stored `failure` that has not expired, or `stale` (a good entry past its
		 * lifetime and inside the window). A use (`touch` true) marks the entry as just used, and first makes the body of an
		 * expired one, since an answer that is too large turns out there and is not kept as stale (section 7.3). A peek
		 * (`touch` false) marks nothing, makes nothing and counts nothing.
		 * @param {string} key
		 * @param {{ touch?: boolean }} [options]
		 * @returns {{ state: "fresh" | "failure" | "stale", entry: object } | null}
		 */
		lookup(key, { touch = true } = {}) {
			const entry = find(key, touch);
			if (entry === null) return null;
			if (clock.now() < entry.expires) return { state: entry.failure === null ? "fresh" : "failure", entry };
			if (entry.failure !== null) return null;
			if (touch && entry.body === null) {
				try {
					makeBody(entry);
				} catch {
					// An answer the codec can't encode can't be served stale either: drop it and let the caller ask again.
					remove(entry);
					return null;
				}
				if (clock.now() >= entry.stale) {
					if (entries.get(entry.key) === entry) remove(entry);
					return null;
				}
			}
			return { state: "stale", entry };
		},

		/**
		 * Keep a resolver answer under the lifetimes of 8.1. An answer with no lifetime is not kept, but its entry comes
		 * back for the queries that waited for it. An older entry under the key goes either way.
		 * @param {string} key
		 * @param {object} info - `{ name, type, class, view, lan, route, dnssec, unchecked }`
		 * @param {object} answer - what the resolver returned
		 * @returns {object} the entry
		 */
		put(key, info, answer) {
			const now = clock.now();
			// made first, so an answer that can't be kept leaves the older entry as it was
			const ttl = lifetimeOf(answer, info, current);
			const entry = makeEntry(key, info, answer, now, ttl ?? 0, null);
			const old = entries.get(key);
			if (old !== undefined) remove(old);
			if (ttl === null || ttl <= 0 || closed) return entry;
			add(entry);
			return entry;
		},

		/**
		 * An entry for an answer that is not kept: what a `lookup` call gets, which stores nothing. It has the lifetime the
		 * answer would have, and no place in the cache.
		 * @param {object} info
		 * @param {object} answer
		 * @returns {object}
		 */
		transient(info, answer) {
			return makeEntry("", info, answer, clock.now(), lifetimeOf(answer, info, current) ?? 0, null);
		},

		/**
		 * Record a failure for a key (section 8.1). An older good entry that can still be served stale is kept, and only
		 * starts its `stale.retry` time; anything else is replaced by a failure entry for `cache.failure` seconds.
		 * @param {string} key
		 * @param {object} info
		 * @param {{ code: number } | null} error - the extended error to send again while the failure is remembered
		 * @returns {object} the entry that now stands for the key
		 */
		fail(key, info, error) {
			const now = clock.now();
			const old = entries.get(key);
			if (old !== undefined && old.failure === null && alive(old, now)) {
				if (now >= old.expires) old.retry = now + current.stale.retry;
				return old;
			}
			if (old !== undefined) remove(old);
			const entry = makeEntry(key, info, null, now, current.cache.failure, { error });
			if (!closed) add(entry);
			return entry;
		},

		/**
		 * The encoded body of an entry, made on first use from its `answer` alone. An answer that is too large becomes a
		 * SERVFAIL body, which stays until the entry expires and is not kept as stale (section 7.3).
		 * @param {object} entry
		 * @returns {object} the body
		 */
		body: makeBody,

		/**
		 * Empty the cache, or take out what matches. Nothing given empties it; `below` takes everything under the name.
		 * @param {{ name?: string, view?: string, below?: boolean }} [what]
		 * @returns {{ removed: number }}
		 */
		flush({ name, view, below } = {}) {
			const wanted = name === undefined ? null : fold(name);
			let removed = 0;
			for (const entry of [...entries.values()]) {
				if (view !== undefined && entry.info.view !== view) continue;
				if (wanted !== null) {
					const own = fold(entry.info.name);
					const match = own === wanted || (below === true && (wanted === "." || own.endsWith(`.${wanted}`)));
					if (!match) continue;
				}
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
				if (entry.seq <= after || now >= entry.stale) continue;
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
					records: answer === null ? [] : [...answer.answers, ...answer.authorities].map((record) => format(record))
				});
				last = entry.seq;
			}
			return { entries: out, next };
		},

		/** @returns {{ entries: number, size: number }} */
		size() {
			return { entries: entries.size, size: total };
		},

		/** Replace the policy. A smaller cache evicts at once. */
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
