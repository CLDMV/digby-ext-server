/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: tests/engine/x6-rows.test.vitest.mjs
 *	@Date: 2026-12-25T15:10:57-08:00 (1798240257)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-25T15:10:57-08:00 (1798240257)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/**
 * @fileoverview Early refresh of popular names (CLDMV/digby#112, DESIGN-r2 section 3.7): rows Z1 to Z4, Z6, Z8 and Z10, and
 * what the brief decided about hits, chains, the order after the reply and the end of a refresh.
 */

import { describe, expect, it } from "vitest";

import { hosted, lan, settle, short, soaOf } from "../helpers/s7b-env.mjs";
import { alias, host, indexOf, part, recA, recCname } from "../helpers/s3-zones.mjs";
import { lives, make, NAME } from "../helpers/x6-env.mjs";

/** Fill at 0, then ask at 10, 20 and 95 s: the third use in the last tenth of a life of 100 s. */
async function due(more = {}) {
	const api = await make(more);
	await api.fill();
	for (const at of [10, 20, 95]) {
		api.to(at);
		api.hit();
	}
	return api;
}

describe("early refresh (Z1, Z2)", () => {
	it("Z1 the third hit in the last tenth is answered from the cache, then one call goes out; later nobody waits", async () => {
		const api = await make();
		expect(await api.fill()).toBe("0 [] 10.0.20.1");
		api.to(10);
		expect(api.hit()).toBe("10.0.20.1");
		api.to(20);
		expect(api.hit()).toBe("10.0.20.1");
		expect(api.calls.length).toBe(1);
		api.to(95);
		expect(api.hit()).toBe("10.0.20.1");
		expect(api.last().answers).toEqual([`${NAME} 5 A 10.0.20.1`]);
		expect(api.calls.length).toBe(2);
		// all four replies were out when the call began
		expect(api.calls[1].begun).toBe(4);
		expect(api.prefetch()).toEqual({ started: 1, failed: 0, skipped: 0 });
		await api.release();
		api.to(105);
		expect(api.hit()).toBe("10.0.20.2");
		expect(api.last().answers).toEqual([`${NAME} 90 A 10.0.20.2`]);
		expect(api.calls.length).toBe(2);
		// the new entry starts with no hits: its second use, near its end, asks nothing
		api.to(190);
		expect(api.hit()).toBe("10.0.20.2");
		expect(api.calls.length).toBe(2);
	});

	it("Z2 two hits are not enough", async () => {
		const api = await make();
		await api.fill();
		api.to(10);
		api.hit();
		api.to(95);
		expect(api.hit()).toBe("10.0.20.1");
		expect(api.calls.length).toBe(1);
		api.to(96);
		api.hit();
		expect(api.calls.length).toBe(2);
	});

	it("Z2 nothing before the last tenth, and the last tenth begins at its first millisecond", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20, 30, 89.999]) {
			api.to(at);
			api.hit();
		}
		expect(api.calls.length).toBe(1);
		api.to(90);
		api.hit();
		expect(api.calls.length).toBe(2);
	});

	for (const [ttl, before, from] of [
		[20, 14.999, 15],
		[10, 4.999, 5]
	]) {
		it(`Z2 a life of ${ttl} s is asked again in its last 5 s`, async () => {
			const api = await make({ ttl });
			await api.fill();
			for (const at of [1, 2, before]) {
				api.to(at);
				api.hit();
			}
			expect(api.calls.length).toBe(1);
			api.to(from);
			api.hit();
			expect(api.calls.length).toBe(2);
		});
	}
});

describe("a refresh that is running, or failed (Z3, Z4)", () => {
	it("Z3 the entry runs out as ever: a question after it joins the refresh and waits", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20, 98]) {
			api.to(at);
			api.hit();
		}
		expect(api.calls.length).toBe(2);
		api.to(101);
		expect(api.hit()).toBe(null);
		expect(api.calls.length).toBe(2);
		await api.release();
		expect(short(api.last())).toBe("0 [] 10.0.20.2");
		expect(api.calls.length).toBe(2);
	});

	it("Z3 a question that joined a refresh which then fails gets the stale answer", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20, 98]) {
			api.to(at);
			api.hit();
		}
		api.to(101);
		api.hit();
		await api.fail();
		expect(short(api.last())).toBe("0 [3] 10.0.20.1");
		expect(api.prefetch().failed).toBe(1);
	});

	it("Z4 after a failure no hit asks again, and the entry is used to its end; then a normal miss and serve-stale", async () => {
		const api = await due();
		await api.fail();
		expect(api.prefetch()).toEqual({ started: 1, failed: 1, skipped: 0 });
		for (const at of [96, 97]) {
			api.to(at);
			expect(api.hit()).toBe("10.0.20.1");
		}
		expect(api.calls.length).toBe(2);
		// the failed refresh set no retry time: the first question after the end asks
		api.to(101);
		expect(api.hit()).toBe(null);
		expect(api.calls.length).toBe(3);
		await api.fail();
		expect(short(api.last())).toBe("0 [3] 10.0.20.1");
	});

	it("Z4 a hit asks again stale.retry after the failure, and not before", async () => {
		const api = await make({ ttl: 1000 });
		await api.fill();
		for (const at of [10, 20, 905]) {
			api.to(at);
			api.hit();
		}
		await api.fail();
		api.to(934.999);
		api.hit();
		expect(api.calls.length).toBe(2);
		api.to(935);
		api.hit();
		expect(api.calls.length).toBe(3);
	});

	it("a refresh that fails after the entry has run out is an ordinary failure", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20, 98]) {
			api.to(at);
			api.hit();
		}
		api.to(101);
		await api.fail();
		// an expired copy is sent after a turn, not at once
		api.ask({ name: NAME }, lan());
		await settle();
		expect(api.calls.length).toBe(2);
		expect(short(api.last())).toBe("0 [3] 10.0.20.1");
		expect(api.prefetch().failed).toBe(1);
	});

	it("a refresh the resolver never ends is a failure at pending.deadline, and the entry stays", async () => {
		const api = await due();
		api.to(98.999);
		expect(api.prefetch().failed).toBe(0);
		api.to(99);
		expect(api.prefetch().failed).toBe(1);
		expect(api.calls[1].options.signal.aborted).toBe(true);
		expect(api.hit()).toBe("10.0.20.1");
	});
});

describe("what would not be kept leaves the good entry (Z10)", () => {
	const many = (question, count) => part({ answers: Array.from({ length: count }, (_, i) => recA(question.name, `10.0.${(i >> 8) & 255}.${i & 255}`, 100)) });
	const cases = [
		["NOERROR without records and without a SOA", () => part({}), 0],
		["a TTL of 0", (question) => part({ answers: [recA(question.name, "10.0.30.1", 0)] }), 0],
		["an answer over the size of one entry", (question) => many(question, 12000), 0],
		["an rcode that is a failure", () => part({ rcode: 2 }), 0],
		["an answer of the wrong shape", () => ({}), 1]
	];
	for (const [what, give, fault] of cases) {
		it(`Z10 ${what}`, async () => {
			const api = await due();
			await api.release(() => true, give);
			api.to(96);
			expect(api.hit()).toBe("10.0.20.1");
			expect(api.calls.length).toBe(2);
			expect(api.prefetch()).toEqual({ started: 1, failed: 1, skipped: 0 });
			expect(api.counters().fault).toBe(fault);
		});
	}

	it("Z10 an answer larger than the whole cache", async () => {
		const api = await due({ policy: { rrl: { rate: 0 }, cache: { size: 1048576 } } });
		await api.release(() => true, (question) => many(question, 5000));
		api.to(96);
		expect(api.hit()).toBe("10.0.20.1");
		expect(api.prefetch().failed).toBe(1);
	});

	it("an NXDOMAIN with a SOA is a success: it takes the entry's place", async () => {
		const api = await due();
		await api.release(() => true, () => part({ rcode: 3, authorities: [soaOf("example.com.")] }));
		api.to(96);
		expect(api.hit()).toBe(3);
		expect(api.prefetch().failed).toBe(0);
	});
});

describe("what sets nothing off (Z6, Z8)", () => {
	const CONTROL = "control.example.com.";

	/**
	 * Three questions for `NAME` at the end of its life, then three for a name with an ordinary answer at the end of its own, in
	 * the same engine: how many calls beyond the fill each name caused. The control shows that this engine does ask early.
	 */
	async function three(give, { ttl = 100, more = {} } = {}) {
		const ordinary = lives(100);
		const api = await make({ answers: (question, options, n) => (question.name === CONTROL ? ordinary : give)(question, options, n), ...more });
		await api.fill();
		await api.fill(CONTROL);
		// inside the last tenth, or the last 5 s, of `NAME`, and before the control's own times
		for (const at of ttl === 100 ? [91, 92, 93] : [ttl - 3, ttl - 2, ttl - 1]) {
			api.to(at);
			api.hit();
		}
		for (const at of [96, 97, 98]) {
			api.to(at);
			api.hit(CONTROL);
		}
		const count = (name) => api.calls.filter((call) => call.question.name === name).length - 1;
		return [count(NAME), count(CONTROL)];
	}

	it("the control: an ordinary answer is asked again once", async () => {
		expect(await three(lives(100))).toEqual([1, 1]);
	});

	it("Z8 an NXDOMAIN", async () => {
		expect(await three(() => part({ rcode: 3, authorities: [soaOf("example.com.", 100, 100)] }))).toEqual([0, 1]);
	});

	it("Z8 a NODATA", async () => {
		expect(await three(() => part({ authorities: [soaOf("example.com.", 100, 100)] }))).toEqual([0, 1]);
	});

	for (const ttl of [5, 9]) {
		it(`Z8 a life of ${ttl} s`, async () => {
			expect(await three(lives(ttl), { ttl })).toEqual([0, 1]);
		});
	}

	it("Z8 prefetch.enabled false", async () => {
		expect(await three(lives(100), { more: { policy: { rrl: { rate: 0 }, prefetch: { enabled: false } } } })).toEqual([0, 0]);
	});

	it("Z8 questions without RD ask nothing and count for nothing", async () => {
		const api = await make();
		await api.fill();
		for (const at of [91, 92, 93]) {
			api.to(at);
			expect(api.hit(NAME, lan(), { rd: false })).not.toBe(null);
		}
		for (const at of [94, 95]) {
			api.to(at);
			api.hit();
		}
		expect(api.calls.length).toBe(1);
		api.to(96);
		api.hit();
		expect(api.calls.length).toBe(2);
	});

	it("switched off while a refresh runs: it ends as ever and no new one starts", async () => {
		const api = await due();
		api.engine.configure({ rrl: { rate: 0 }, prefetch: { enabled: false } });
		await api.release();
		for (const at of [186, 187, 188]) {
			api.to(at);
			expect(api.hit()).toBe("10.0.20.2");
		}
		expect(api.calls.length).toBe(2);
	});

	it("Z6 a zone added over the name between the store and the hit: the zone answers and nothing is asked", async () => {
		const api = await make();
		await api.fill();
		await api.fill("www.example.org.");
		for (const at of [10, 20]) {
			api.to(at);
			api.hit();
			api.hit("www.example.org.");
		}
		api.push(indexOf([hosted("example.com.", { "www.example.com.": host("10.0.40.1") })]));
		api.to(95);
		expect(api.hit()).toBe("10.0.40.1");
		expect(api.calls.length).toBe(2);
		// the control: a name the zone does not cover is asked again
		api.hit("www.example.org.");
		expect(api.calls.length).toBe(3);
		expect(api.prefetch()).toEqual({ started: 1, failed: 0, skipped: 0 });
	});

	it("a flush while a refresh runs: it stores nothing", async () => {
		const api = await due();
		api.engine.cache.flush({});
		await api.release();
		api.to(96);
		expect(api.hit()).toBe(null);
		expect(api.calls.length).toBe(3);
	});

	it("close ends a refresh: no timer is left, and its late answer raises nothing", async () => {
		const api = await due();
		expect(api.calls.length).toBe(2);
		api.engine.close();
		expect(api.clock.pending()).toBe(0);
		await api.release();
		expect(api.counters().fault).toBe(0);
	});

	it("a reply that could not be sent still sets the refresh off", async () => {
		const api = await make();
		await api.fill();
		for (const at of [10, 20]) {
			api.to(at);
			api.hit();
		}
		api.to(95);
		api.channel.full(true);
		api.hit();
		expect(api.calls.length).toBe(2);
		expect(api.counters().dropped.send).toBe(1);
	});
});

describe("a chain: each link by itself, once for each question (brief points 4 and 5)", () => {
	const zone = () =>
		hosted("lan.example.org.", {
			"a.lan.example.org.": alias("one.example.net."),
			"b.lan.example.org.": alias("two.example.net."),
			"c.lan.example.org.": alias("three.example.net.")
		});
	const chain = (ttls) => (question, options, n) => {
		const link = { "one.example.net.": "b.lan.example.org.", "two.example.net.": "c.lan.example.org." }[question.name];
		const ttl = ttls[question.name];
		return link === undefined ? part({ answers: [recA(question.name, `10.0.20.${n}`, ttl)] }) : part({ answers: [recCname(question.name, link, ttl)], next: link });
	};
	const START = "a.lan.example.org.";
	const asked = (api, from) => api.calls.slice(from).map((call) => call.question.name);

	/** Ask for the start of the chain, let every call end, and name the calls that went out for it. */
	async function walk(api) {
		const from = api.calls.length;
		await api.fill(START);
		return asked(api, from);
	}

	it("point 4: a question that waits twice counts the link it had once", async () => {
		const api = await make({ zones: [zone()], answers: chain({ "one.example.net.": 1000, "two.example.net.": 5, "three.example.net.": 5 }) });
		await walk(api);
		api.to(100);
		expect(await walk(api)).toEqual(["two.example.net.", "three.example.net."]);
		api.to(905);
		// the second use of the first link, over three runs: not yet popular
		expect(await walk(api)).toEqual(["two.example.net.", "three.example.net."]);
		api.to(920);
		expect(await walk(api)).toEqual(["two.example.net.", "three.example.net.", "one.example.net."]);
		expect(api.prefetch().started).toBe(1);
	});

	it("point 5: only the link that is due is asked again", async () => {
		const api = await make({ zones: [zone()], answers: chain({ "one.example.net.": 1000, "two.example.net.": 100, "three.example.net.": 1000 }) });
		await walk(api);
		for (const at of [10, 20]) {
			api.to(at);
			expect(await walk(api)).toEqual([]);
		}
		api.to(95);
		expect(await walk(api)).toEqual(["two.example.net."]);
		expect(api.prefetch().started).toBe(1);
	});

	it("point 4: what a question fetched itself is not a hit", async () => {
		const api = await make({ zones: [zone()], answers: chain({ "one.example.net.": 100, "two.example.net.": 100, "three.example.net.": 100 }) });
		await walk(api);
		for (const at of [10, 95]) {
			api.to(at);
			expect(await walk(api)).toEqual([]);
		}
		expect(api.prefetch().started).toBe(0);
		api.to(96);
		expect(await walk(api)).toEqual(["one.example.net.", "two.example.net.", "three.example.net."]);
	});
});
