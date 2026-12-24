/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/aside-engine.test.vitest.mjs
 *	@Date: 2026-12-23T22:00:00-08:00 (1798092000)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T22:00:00-08:00 (1798092000)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Records set aside (CLDMV/digby#77) through the whole engine: rows 22 and 23. Rows 1 to 21 and 24 are in
 * `aside.test.vitest.mjs`.
 */

import { describe, expect, it } from "vitest";
import { down, env, hosted, lan, once } from "../helpers/s7b-env.mjs";
import { T, cut, glue, host, indexOf, node } from "../helpers/s3-zones.mjs";

const Z = "example.com.";

describe("a record set aside, through the engine", () => {
	it("row 22: an error until a push without the mark, then the data", async () => {
		const name = "www.example.com.";
		const closed = { ...node(), aside: { types: [T.A], rest: false, below: false } };
		const api = await env({ zones: [hosted(Z, { [name]: closed })] });
		await once(api, { name });
		const first = api.last();
		api.push(indexOf([hosted(Z, { [name]: host("10.0.10.20") })]));
		const second = await once(api, { name });
		expect({ first, second, calls: api.calls.length }, "row 22").toEqual({
			first: { rcode: 2, ad: false, answers: [], authorities: [], error: [14] },
			second: "0 [] 10.0.10.20",
			calls: 0
		});
	});

	it("row 23: the resolver is told that a closed name server has no address", async () => {
		const ns = "ns1.sub.example.com.";
		const closed = { ...glue(), aside: { types: [T.A], rest: false, below: false } };
		const told = {};
		const api = await env({
			zones: [hosted(Z, { "sub.example.com.": cut(ns), [ns]: closed })],
			begin: (question, options) => {
				told.servers = options.route.servers;
				told.said = options.address(ns, options.route);
			}
		});
		await once(api, { name: "x.sub.example.com." }, lan(), down);
		expect({ ...told, rcode: api.last().rcode, calls: api.calls.length }, "row 23").toEqual({
			servers: [{ name: ns, addresses: [] }],
			said: { addresses: [] },
			rcode: 2,
			calls: 1
		});
	});
});
