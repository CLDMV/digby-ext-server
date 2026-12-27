/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: src/lib/engine/transport.mjs
 *	@Date: 2026-12-25T11:49:10-08:00 (1798228150)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T11:49:10-08:00 (1798228150)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview What each transport can do (CLDMV/digby#115, slice E1). Every fact about a transport that the engine acts on is a
 * column here, and no other file of the engine asks for a transport by its name (`session.mjs` names the one it opens).
 *
 * - `limited`: replies pass the rate limiter.
 * - `whole`: a reply may be up to 65,535 octets and is never cut to the client's UDP size.
 * - `minimal`: ANY may be answered with one type only.
 * - `keepalive`: the answer names the idle time when asked (RFC 7828).
 * - `padded`: the answer is padded when the query asked (RFC 7830, RFC 8467 section 4.1: encrypted transports only).
 */

const facts = (limited, whole, minimal, keepalive, padded) => Object.freeze({ limited, whole, minimal, keepalive, padded });

/** By name. It has no prototype, so only these four names find a row. */
export const TRANSPORTS = Object.freeze(
	Object.assign(Object.create(null), {
		udp: facts(true, false, true, false, false),
		tcp: facts(false, true, false, true, false),
		tls: facts(false, true, false, true, true),
		https: facts(false, true, false, false, true)
	})
);

/** The one that cuts a reply to the client's size: a lookup shows this unless it is told otherwise. */
export const SHORTEST = "udp";
