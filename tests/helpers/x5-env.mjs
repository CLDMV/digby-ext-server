/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/x5-env.mjs
 *	@Date: 2026-12-25T20:00:00-08:00 (1798257600)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T20:00:00-08:00 (1798257600)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview A stand-in for the resolver in the rows of X5 (CLDMV/digby#13, #16). It keeps the resolver's rule 5: for a
 * client outside, a name `address` calls hidden is never asked about.
 */

import { part, recA, recCname } from "./s3-zones.mjs";
import { reject, soaOf } from "./s7b-env.mjs";

/**
 * What the calls of an engine answer, following `aliases`. `outside` collects the names it asked about, `blocked` those it
 * refused to.
 * @param {object} [args]
 * @param {Record<string, string>} [args.aliases] - what public DNS says is an alias
 * @returns {{ answers: Function, outside: string[], blocked: string[] }}
 */
export function rules({ aliases = {} } = {}) {
	const outside = [];
	const blocked = [];
	const answers = (question, options) => {
		const reach = (name) => {
			if (options.lan !== true && options.address(name, { kind: "hidden" }) !== null) {
				blocked.push(name);
				throw reject("address");
			}
			outside.push(name);
		};
		const chain = [];
		let name = question.name;
		for (;;) {
			reach(name);
			const target = aliases[name];
			if (target === undefined) break;
			chain.push(recCname(name, target));
			if (options.stop(target)) return part({ answers: chain, next: target });
			name = target;
		}
		if (question.type === 1) return part({ answers: [...chain, recA(name, "203.0.113.7")] });
		return part({ answers: chain, authorities: [soaOf(".")] });
	};
	return { answers, outside, blocked };
}
