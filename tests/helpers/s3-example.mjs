/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/helpers/s3-example.mjs
 *	@Date: 2026-12-23T10:22:24-08:00 (1798050144)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-23T10:22:24-08:00 (1798050144)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */
/**
 * @fileoverview The example zone of DESIGN 6.3 (CLDMV/digby#13, slice S3), written out once for the suites that use it.
 */

import { alias, cut, ent, glue, host, hosted, rr, T } from "./s3-zones.mjs";

/** `example.com.` as the worked example of 6.3 has it, SOA serial 7 minimum 300 (ttl 3600). */
export const example = (over = {}) =>
	hosted(
		"example.com.",
		{
			"www.example.com.": host("10.0.10.20"),
			"alias.example.com.": alias("www.example.com."),
			"loop.example.com.": alias("loop.example.com."),
			"out.example.com.": alias("www.example.net."),
			"gone.example.com.": alias("missing.example.com."),
			"apps.example.com.": ent(),
			"*.apps.example.com.": host("10.0.10.30"),
			"y.apps.example.com.": ent(),
			"x.y.apps.example.com.": host("10.0.10.31"),
			"sub.example.com.": cut("ns1.sub.example.com.", "ns.example.net."),
			"ns1.sub.example.com.": glue(rr(T.A, 3600, { address: "10.0.10.53" })),
			...over
		},
		{ serial: 7 }
	);
