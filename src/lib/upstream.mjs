/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/upstream.mjs
 *	@Date: 2026-12-25T19:59:15-08:00 (1798257555)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T19:59:15-08:00 (1798257555)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview The one way from the server to the resolver (CLDMV/digby#16): it asks, passes on the listeners, and shows Digby's
 * own packets. The resolver is optional: it may be missing, switched off or not ready, and then a question is `unready` and no
 * packet is ours. Everything comes in, so nothing here reads the host.
 */

/** The listeners are told again at most once in this time, in milliseconds. */
const AGAIN = 1000;

let held = null;

/** What the server's `activate` holds, or null to let go of it. */
export function hold(upstream) {
	held = upstream;
}

/** What `activate` holds, or null. */
export const peek = () => held;

/**
 * @param {object} options
 * @param {() => object|undefined} options.reach the resolver's leaves, or undefined
 * @param {(fn: () => any) => any} options.apart runs a function as the server's own work: a packet arrives in no call of ours
 * @param {() => number} options.now milliseconds
 * @param {(names: string[]|null, all: boolean) => void} [options.changed] the checks of these domains were switched off or on;
 *   null: nobody can say of which. `all`: nothing that was kept may be used
 */
export function createUpstream({ reach, apart, now, changed = () => {} }) {
	/** The resolver's leaves, and its function that knows its own packets: always from the same look. */
	let surface = null;
	let arrived = null;
	let looked = false;
	/** What we follow the resolver's entries for single domains with: `{ at, by, off, spoke }`: its leaves and its `own` of that time,
	 * what ends it, and whether it has said what its answers rest on. */
	let followed = null;
	let kept = null;
	let told = false;
	let toldAt = -Infinity;
	let stopped = false;
	/**
	 * What everything kept of the resolver rests on, in its own words: it is only stored, and given to the resolver that is followed
	 * next, which says whether that still holds. Null: nothing is kept. Empty: nobody can say, since a resolver answered that wasn't
	 * followed, or that hasn't said it.
	 */
	let rests = null;
	let missing;
	const warned = new Set();

	/** The resolver's leaves, or null. */
	function find() {
		if (surface !== null) return surface;
		looked = true;
		missing = undefined;
		try {
			const found = apart(reach);
			if (typeof found?.resolve === "function") {
				arrived = apart(() => found.listeners.own());
				surface = found;
			}
		} catch (error) {
			missing = error;
		}
		if (surface === null) unfollow();
		else follow();
		return surface;
	}

	/**
	 * Be told of the entries for single domains, once for each resolver: other leaves (it was mounted again) or another `own` (it was
	 * started again, and gives another one each time) are another resolver. Once it follows, whatever was kept unchecked goes, since
	 * nobody can say what changed while nobody followed. Whether the rest may stay the resolver says itself, by `rests`. An `unready`
	 * alone says nothing of that: during an outage every question may end so, and what was kept is needed then.
	 */
	function follow() {
		const found = surface;
		if (stopped || (followed?.at === found && followed.by === arrived)) return;
		unfollow();
		let can = false;
		try {
			can = apart(() => typeof found.trust?.follow === "function");
		} catch (error) {
			say("the resolver can't be followed", error);
		}
		if (!can) return;
		const mine = { at: found, by: arrived, off: null, spoke: false };
		const told = ({ names, all }, basis) => {
			if (stopped) return;
			// not from the one before, which may say its last word late
			if (basis !== undefined && followed === mine) {
				rests = basis;
				mine.spoke = true;
			}
			if (names.length > 0 || all === true) changed(names, all === true);
		};
		followed = mine;
		mine.off = new Promise((resolve) => resolve(apart(() => found.trust.follow(told, rests)))).then(
			(off) => {
				if (!stopped) changed(null, false);
				return off;
			},
			(error) => {
				say("the resolver can't be followed", error);
				// tried again at the next look
				if (followed === mine) followed = null;
				return null;
			}
		);
	}

	function unfollow() {
		const was = followed;
		followed = null;
		was?.off.then((off) => off && apart(off)).catch(() => {});
	}

	function forget() {
		surface = null;
		arrived = null;
		looked = false;
	}

	/** Give the resolver a list, when it is there. It never rejects: a resolver that can't take it now is told again later. */
	async function tell(list) {
		const found = find();
		if (found === null) return false;
		told = true;
		try {
			await apart(() => found.listeners.set({ listeners: list }));
		} catch {
			forget();
		}
		return true;
	}

	/** After an `unready`: look again, and give a resolver that has started anew the listeners it lost. */
	function again() {
		forget();
		if (stopped || kept === null) return;
		const at = now();
		if (at - toldAt < AGAIN) return;
		if (find() === null) return;
		toldAt = at;
		tell(kept);
	}

	/** A line in the log, each once. */
	function say(what, cause) {
		const line = `${what}: ${cause.code ?? cause.name}: ${cause.message}`;
		if (warned.has(line)) return;
		warned.add(line);
		console.warn(`[digby.server] ${line}`);
	}

	/** The rejection for a resolver that isn't there. A cause is logged once: it is no ordinary absence. */
	function unready(cause) {
		if (cause !== undefined) say("the resolver can't be reached", cause);
		return Object.assign(new Error("the resolver isn't there", { cause }), { code: "unready" });
	}

	async function resolve(question, options) {
		const found = stopped ? null : find();
		if (found === null) {
			const error = unready(stopped ? undefined : missing);
			again();
			throw error;
		}
		try {
			const answer = await apart(() => found.resolve(question, options));
			if (!followed?.spoke) rests = "";
			return answer;
		} catch (error) {
			const code = error?.code;
			// the resolver's codes are in small letters; a leaf that is gone, or that we may not call, has none or one in capitals
			if (typeof code === "string" && /^[a-z]/.test(code)) {
				if (code === "unready") again();
				throw error;
			}
			forget();
			// the same leaves are still there: what was thrown is the resolver's own. Else they are gone, or we may not call them
			if (code !== "PERMISSION_DENIED" && find() === found) throw error;
			again();
			throw unready(error);
		}
	}

	// Synchronous, and without a warning: every packet comes through here. So it calls the function the resolver gave, not a leaf,
	// which costs more than 10 µs. The function is taken again before the resolver is given listeners, and without listeners it sends
	// nothing: so after a restart of it none of its packets meets an old one. A missing resolver is not looked up for each packet;
	// the next question looks again. What the function says is judged by the engine.
	function own(bytes, from) {
		if (stopped || (surface === null && (looked || find() === null))) return false;
		return arrived(bytes, from);
	}

	async function listeners(list) {
		if (stopped) return;
		kept = list.map((each) => ({ ...each }));
		forget();
		await tell(kept);
	}

	// The empty list, so that the resolver stops asking on its own for a server that is gone.
	function stop() {
		if (stopped) return;
		stopped = true;
		unfollow();
		if (told) tell([]);
	}

	// Whether a resolver is there to be asked, ready or not. Looked up now: it may have been switched off since the last question.
	function there() {
		if (stopped) return false;
		forget();
		return find() !== null;
	}

	// For the server's job: a resolver that was switched off or started anew is seen without any question for it, and without
	// that an answer from the cache would never ask.
	function look() {
		if (stopped) return;
		forget();
		find();
	}

	return Object.freeze({ resolve, own, listeners, there, look, stop });
}
