/**
 *
 *	@Project: @cldmv/digby-ext-server
 *	@Filename: rummage.manifest.mjs
 *	@Date: 2026-10-31T21:58:48-07:00 (1793509128)
 *	@Author: Nate Corcoran <CLDMV>
 *	@Email: <Shinrai@users.noreply.github.com>
 *	-----
 *	@Last modified by: Nate Corcoran <CLDMV> (Shinrai@users.noreply.github.com)
 *	@Last modified time: 2026-12-20T15:08:24-08:00 (1797808104)
 *	-----
 *	@Copyright: Copyright (c) 2013-2026 Catalyzed Motivation Inc. All rights reserved.
 *
 */

/*
 * THE manifest — rummage discovers this package by this file's PRESENCE and reads
 * its default export. Almost everything is derived, so this stays small:
 *
 *   id / slug     from the package name        version   from package.json
 *   main          from package.json `main`     browser   the "./view" exports subpath
 *   activationEvents  defaults to ["onStartup"]
 *   contributes   auto-loaded from rummage.manifest.jsonv when that file exists
 *   displayName / description  from <i18n.prefix>.displayName / .description
 *
 * THE SECTIONAL LAYOUT (every extension, and any separable core section, uses it):
 *   src/api/server/   node slothlet leaves — the ext-host mounts them at
 *                       ext.<app>.server.*; siblings reach each other via `self`
 *   src/view/server/  composed RENDERER leaves — the folder's presence opts the
 *                       package into view composition (same mount, renderer instance)
 *   src/lib/            internal shared code + framework-called hooks (server-attach)
 *   sql/                declarative schema + settings (drizzle; `rummage generate`)
 *
 * Declare only what rummage cannot know:
 *   protocol.version   which extension protocol this targets (absent FAILS CLOSED)
 *   i18n.prefix        your app's i18n namespace; {slug} is expanded
 *   required           true if the user must not be able to disable it
 *   platforms          ["desktop"] etc. — omit to activate everywhere
 *   server.attach      an exports subpath exporting attachServer(app, host), for web
 */

export default {
	protocol: { version: "1.0" },
	i18n: { prefix: "server" },
	// The DNS wire codec lives in the wire extension (CLDMV/digby#42): the loader mounts and activates it
	// BEFORE this one, and the root leaf's activate() reads self.wire (imported from @cldmv/rummage/runtime)
	// and throws unless self.wire.decode is a function — a missing or unpublished wire surface fails the mount.
	// The resolver (digby-ext-resolver) is not listed: it is optional. The server's own zones answer without it, and it may be
	// switched off while the server runs, so src/lib/upstream.mjs reaches for it at each use. An app names both extensions.
	requires: ["@cldmv/digby-ext-wire"],
	// The policy (slice S10): one record, `server-policy`. No record means the defaults.
	records: {
		"server-policy": { scope: "org", title: "server policy", unique: ["key"], mergeable: [] }
	},
	// The record's write announces itself content-free; the job reads it again.
	subscribes: ["data:changed"],
	// The compiled views classifier (CLDMV/digby#63): views pushes its snapshot at the end of its compile tick,
	// and nobody else may. The leaf is not in `public`, and the entry is relative to this package's OWN mount —
	// the slug: rummage resolves it as mountPathOf(ext) + "." + entry, so "snapshot.set" opens
	// server.snapshot.set. "server.snapshot.set" would open server.server.snapshot.set, a leaf that does not
	// exist, and nothing refuses it at boot (rummage docs/extension-host.md:330 — "drive.scope" sits on the
	// registrant whose leaf is project.drive.scope).
	// The compiled zones (CLDMV/digby#13, section 4.1): zones pushes them, and asks for and ends the holds of a privacy change. One leaf
	// each, because `callers` grants per leaf.
	callers: {
		"snapshot.set": ["@cldmv/digby-ext-views"],
		"snapshot.zones.set": ["@cldmv/digby-ext-zones"],
		"snapshot.zones.hold": ["@cldmv/digby-ext-zones"],
		"snapshot.zones.release": ["@cldmv/digby-ext-zones"],
		// Whether a name is one that is answered here and never asked in public (CLDMV/digby#13): for zones, which has to know it of a zone that is switched off.
		"names.kept": ["@cldmv/digby-ext-zones"],
		// Who would stop being inside under a classifier that isn't saved yet (CLDMV/digby#113): views asks before it saves.
		"askers.leaving": ["@cldmv/digby-ext-views"],
		// What is wrong with the DNS server, with addresses of devices (CLDMV/digby#18): for the health page alone.
		findings: ["@cldmv/digby-ext-health"],
		// Which classifier the server answers with (CLDMV/digby#159): views asks while it has a fault to report.
		"snapshot.served": ["@cldmv/digby-ext-views"]
	}
};
