/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/findings.mjs
 *	@Date: 2026-12-25T22:00:00-08:00 (1798264800)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T22:00:00-08:00 (1798264800)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What the server tells the health page is wrong with it (CLDMV/digby#18). It words and weighs what others have
 * judged: the policy's reader and the list of askers. No clock of its own.
 */

/** The most names in one list of `values`, and the longest text health takes. */
const LIST = 50;
const TEXT = 500;

const finding = (code, subject, weight, since, reason, values) => ({ code, subject, weight, since: new Date(since).toISOString(), reason, values, link: "server" });

/** The record of the policy can't be used. The policy before it goes on, or the defaults after a restart. */
function policyFindings({ error }, first) {
	if (error === null) return [];
	const { field } = error;
	const since = first.of("server.policy");
	if (field === null) return [finding("server.policy", "policy", "risk", since, "unread", {})];
	return [finding("server.policy", "policy", "risk", since, "damaged", { field: field.slice(0, TEXT) })];
}

/** One finding for each address, however many listeners it asks on. `since` of a stranger is in seconds. */
function strangerFindings(strangers) {
	const addresses = new Map();
	for (const each of strangers) {
		const rows = addresses.get(each.address);
		if (rows === undefined) addresses.set(each.address, [each]);
		else rows.push(each);
	}
	return [...addresses].map(([address, rows]) => {
		const since = Math.min(...rows.map((row) => row.since)) * 1000;
		const reason = rows.some((row) => row.reason === "outside") ? "outside" : "recursion";
		const listeners = [...new Set(rows.map((row) => row.listener).filter((name) => name !== null))].slice(0, LIST).map((name) => name.slice(0, TEXT));
		const asked = rows.reduce((sum, row) => sum + row.asked, 0);
		return finding("server.stranger", address, "outage", since, reason, { address, listeners, asked });
	});
}

/**
 * The findings, as health reads them.
 * @param {object} input
 * @param {{ error: null|{ field: string|null } }} input.policy `state()` of the policy's reader
 * @param {object[]} input.strangers `strangers()` of the list of askers
 * @param {{ of: (key: string) => number, end: () => void }} input.first of `createFirst`
 * @returns {object[]} new objects every call
 */
export function findingsOf({ policy, strangers, first }) {
	const list = [...policyFindings(policy, first), ...strangerFindings(strangers)];
	first.end();
	return list;
}
