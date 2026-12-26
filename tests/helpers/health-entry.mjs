/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/health-entry.mjs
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
 * @fileoverview The rules health holds a finding to, copied as data from `digby-ext-health/src/lib/entry.mjs` (the server
 * doesn't depend on health). Health drops a finding that breaks one.
 */

const WORD = "[a-z][a-z0-9]*(?:-[a-z0-9]+)*";
const DATE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})$/;

const short = (value) => value === null || typeof value === "boolean" || Number.isFinite(value) || (typeof value === "string" && value.length <= 500);

/** @returns {string[]} the fields health would refuse; none for a good finding of the server */
export function broken(finding) {
	const { code, subject, weight, since, reason, values, link } = finding;
	const rules = {
		code: new RegExp(`^server\\.${WORD}$`).test(code),
		subject: typeof subject === "string" && subject.length >= 1 && subject.length <= 200,
		weight: ["note", "risk", "outage"].includes(weight),
		since: typeof since === "string" && DATE.test(since) && Number.isFinite(Date.parse(since)),
		reason: new RegExp(`^${WORD}$`).test(reason),
		link: typeof link === "string",
		values:
			Object.getPrototypeOf(values) === Object.prototype &&
			Object.keys(values).length <= 20 &&
			Object.values(values).every((value) => (Array.isArray(value) ? value.length <= 50 && value.every(short) : short(value)))
	};
	return Object.keys(rules).filter((field) => !rules[field]);
}
