/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/askers.mjs
 *	@Date: 2026-12-25T21:36:27-08:00 (1798263387)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T21:36:27-08:00 (1798263387)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Who asks, by address and listener (CLDMV/digby#113): how many questions each sent in the last ten minutes, and which
 * of them, with a private address, are in no internal view that may use recursion. Such a device gets no names from the internet, and
 * neither does anything behind it. Addresses and counts only, in memory: no name, no type, no log line.
 *
 * Addresses inside and outside stand in the same table, so one that changes sides keeps its count. An entry is a stranger while
 * `since` is set, and only `judge` and `lapse` set or clear it.
 */

import { listenerKey, textOf } from "./address.mjs";
import { classified } from "./classified.mjs";

const MINUTE = 60_000;
/** The minutes counted: the running one and the nine before it. */
const SLOTS = 10;
const WINDOW = SLOTS * MINUTE;
/** More questions than this in the window make an address busy. */
const BUSY = 50;
/** How long a stranger that asks nothing stays one, in ms. */
const LASTS = 24 * 60 * MINUTE;
/** The most entries, and how many a full table keeps when it is tidied. */
const LIMIT = 1024;
const KEEP = 512;
/** The most entries of one answer, and the strangers a full table holds a place for. */
const SHOWN = 64;

/**
 * Where a client stands: `inside` is an internal view that may use recursion.
 * @param {{ internal: boolean, recursion: boolean }} client
 * @returns {"inside"|"outside"|"recursion"}
 */
function placeOf(client) {
	if (client.internal !== true) return "outside";
	return client.recursion === true ? "inside" : "recursion";
}

/** The minute a time in ms is in. */
const minuteOf = (now) => Math.floor(now / MINUTE);

/** The questions of an entry in the window. */
function countOf(entry, minute) {
	// the slots of the minutes that went by since the entry was last looked at are empty
	for (let past = Math.max(entry.minute + 1, minute - SLOTS + 1); past <= minute; past++) entry.slots[past % SLOTS] = 0;
	if (minute > entry.minute) entry.minute = minute;
	let sum = 0;
	for (const slot of entry.slots) sum += slot;
	return sum;
}

const busy = (entry, minute) => countOf(entry, minute) > BUSY;

/** The entries with their counts, the most questions first, then the latest. */
function busiest(entries, minute) {
	return entries.map((entry) => ({ entry, asked: countOf(entry, minute) })).sort((a, b) => b.asked - a.asked || b.entry.last - a.entry.last);
}

/** How long an entry has asked, less how long it has been silent, in whole windows. A burst has none, whatever it asks. */
const standing = (entry, now) => Math.trunc((2 * entry.last - entry.first - now) / WINDOW);

/**
 * Who stays in a full table, `KEEP` at most. First the strangers that have been one the longest, `SHOWN` at most: a router refused once
 * hours ago asks too little to stay by itself, and a later burst of refused ones can't take its place. Then whoever has asked over the
 * longest time, and among equals the one with the most questions. Who has been silent for a window longer than it ever asked goes.
 * @param {object[]} entries
 * @param {number} now
 * @returns {Set<object>}
 */
function staying(entries, now) {
	const kept = new Set(
		entries
			.filter((entry) => entry.since !== null)
			.sort((a, b) => a.since - b.since)
			.slice(0, SHOWN)
	);
	const others = busiest(entries, minuteOf(now)).filter(({ entry }) => !kept.has(entry) && standing(entry, now) >= 0);
	others.sort((a, b) => standing(b.entry, now) - standing(a.entry, now));
	for (const { entry } of others.slice(0, KEEP - kept.size)) kept.add(entry);
	return kept;
}

/** What `leaving` says of the view a client is in. */
const side = (client) => ({ view: client.view, internal: client.internal === true, recursion: client.recursion === true });

/**
 * @param {object} args
 * @param {(octets: Uint8Array) => boolean} args.near - a private address, or one of this machine's networks
 * @param {() => object|null} args.views - the current views snapshot
 * @param {{ now: () => number, wall: () => number }} args.clock - the engine's: ms, and seconds
 * @returns {{ asked: Function, turned: Function, strangers: Function, leaving: Function, size: Function }}
 */
export function createAskers({ near, views, clock }) {
	const table = new Map();
	let seen = null;
	let tidied = -Infinity;
	let missed = 0;

	/** A stranger that has asked nothing for a day is one no longer. */
	function lapse(entry, now) {
		if (now - entry.last < LASTS) return;
		entry.turned = false;
		entry.since = null;
	}

	/** Whether an entry is a stranger, after anything about it changed. */
	function judge(entry, now) {
		if (placeOf(entry.client) === "inside") {
			entry.turned = false;
			entry.since = null;
		} else if (entry.near && entry.since === null && (entry.turned || busy(entry, minuteOf(now)))) {
			entry.since = Math.floor(clock.wall());
		}
	}

	/**
	 * Put every entry through a views snapshot that wasn't seen yet, so that a change shows before an address asks again. Every
	 * function starts here.
	 * @returns {number} the time now
	 */
	function settle() {
		const now = clock.now();
		const snapshot = views();
		if (snapshot === null || snapshot === seen) return now;
		seen = snapshot;
		for (const entry of table.values()) {
			lapse(entry, now);
			try {
				entry.client = classified(snapshot, entry.text, entry.listener);
			} catch {
				// this one keeps its place
				continue;
			}
			judge(entry, now);
		}
		return now;
	}

	/**
	 * Make room in a full table: all but those that `staying` names go. At most once a minute.
	 * @param {number} now
	 */
	function tidy(now) {
		if (now - tidied < MINUTE) return;
		tidied = now;
		for (const entry of table.values()) lapse(entry, now);
		const kept = staying([...table.values()], now);
		for (const [key, entry] of table) if (!kept.has(entry)) table.delete(key);
	}

	return {
		/**
		 * One question. A new entry is made only for a client that is inside or near: a public stranger never gets one.
		 * @param {Uint8Array} octets
		 * @param {string|null} listener
		 * @param {object} client - what it classified as
		 */
		asked(octets, listener, client) {
			const now = settle();
			const text = textOf(octets);
			const key = listenerKey(text, listener);
			const minute = minuteOf(now);
			let entry = table.get(key);
			if (entry === undefined) {
				const local = near(octets);
				if (!local && placeOf(client) !== "inside") return;
				if (table.size >= LIMIT) tidy(now);
				if (table.size >= LIMIT) {
					missed++;
					return;
				}
				entry = { text, listener, near: local, slots: new Array(SLOTS).fill(0), minute, first: now, last: now, client, turned: false, since: null };
				table.set(key, entry);
			} else {
				lapse(entry, now);
			}
			countOf(entry, minute);
			entry.slots[minute % SLOTS]++;
			entry.last = now;
			entry.client = client;
			judge(entry, now);
		},

		/**
		 * The last question from here was refused or limited.
		 * @param {Uint8Array} octets
		 * @param {string|null} listener
		 */
		turned(octets, listener) {
			const now = settle();
			const entry = table.get(listenerKey(textOf(octets), listener));
			if (entry === undefined) return;
			lapse(entry, now);
			entry.turned = true;
			judge(entry, now);
		},

		/**
		 * The strangers, the busiest first.
		 * @returns {{ address: string, listener: string|null, asked: number, refused: boolean, reason: "outside"|"recursion", since: number }[]}
		 */
		strangers() {
			const now = settle();
			for (const entry of table.values()) lapse(entry, now);
			const found = [...table.values()].filter((entry) => entry.since !== null);
			return busiest(found, minuteOf(now))
				.slice(0, SHOWN)
				.map(({ entry, asked }) => ({ address: entry.text, listener: entry.listener, asked, refused: entry.turned, reason: placeOf(entry.client), since: entry.since }));
		},

		/**
		 * The busy clients that are inside now and would not be under another classifier. It changes no entry, and it names public
		 * addresses too.
		 * @param {(address: string, listener: string|null) => object} classify - of the views as they would be
		 * @returns {{ address: string, listener: string|null, asked: number, before: object, after: object }[]}
		 * @throws what `classify` throws: a guess would be worse
		 */
		leaving(classify) {
			const minute = minuteOf(settle());
			const inside = [...table.values()].filter((entry) => placeOf(entry.client) === "inside" && busy(entry, minute));
			const out = [];
			for (const { entry, asked } of busiest(inside, minute)) {
				if (out.length === SHOWN) break;
				const after = classified({ classify }, entry.text, entry.listener);
				if (placeOf(after) !== "inside") out.push({ address: entry.text, listener: entry.listener, asked, before: side(entry.client), after: side(after) });
			}
			return out;
		},

		/** @returns {{ kept: number, missed: number }} the entries held, and the questions not counted for lack of room */
		size() {
			return { kept: table.size, missed };
		}
	};
}
