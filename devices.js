// One shelter on several devices. The box that opens over the game, and the copying to and from the online save.
// The game calls join(callback) once and open() for the box. How it works and why: docs/DECISIONS.md.
// The address below is public. What protects a shelter is its code: the save server never lists them. Never put a
// password here.
(() => {
	"use strict";

	// Where server/save_server.py can be reached, without a slash at the end. Empty switches all of this off.
	const SERVER = "https://palomar-wmi-ws2.sungrazer-kettle.ts.net:10000";

	const SAVE = "last-sanctuary/user://shelter.json";
	// What this device knows about the online save: the code, this device's own id, "base" (the online version it last
	// had), "push" (the id of its last upload), "seen" (everyone's last upload that went into it) and "touched" (played
	// here since that upload).
	const LINK = "last-sanctuary/link";
	// The shelter that was not chosen, in case that was a mistake.
	const SPARE = "last-sanctuary/other-shelter";

	// No letters or digits that look alike.
	const LETTERS = "ABCDEFGHJKMNPQRSTUVWXYZ23456789";
	const CODE_LENGTH = 12;
	const EVERY = 15000;
	// A tap after this long without one first looks whether another device has moved on.
	const IDLE = 10000;
	// Browsers refuse larger uploads from a page that is closing.
	const KEEPALIVE_MOST = 60000;

	let game = null;
	let opened = false;
	let box = null;
	let link = read(LINK);
	let busy = false;
	let again = false;
	let asking = false;
	let outdated = false;
	let lastTouch = 0;
	let savedAt = 0;
	let trouble = false;

	function text(key) {
		try {
			return localStorage.getItem(key) || "";
		} catch (e) {
			return "";
		}
	}

	function read(key) {
		try {
			return JSON.parse(text(key));
		} catch (e) {
			return null;
		}
	}

	function keep(key, value) {
		try {
			localStorage.setItem(key, value);
			return true;
		} catch (e) {
			return false;
		}
	}

	const keepLink = () => keep(LINK, JSON.stringify(link));

	// Played here since the last upload, or that upload was never confirmed.
	const unsent = () => link.touched || link.push !== (link.seen[link.id] ?? null);

	function random(length) {
		// 248 is the largest multiple of the 31 letters in a byte, so every letter is equally likely.
		let result = "";
		while (result.length < length) {
			const [byte] = crypto.getRandomValues(new Uint8Array(1));
			if (byte < 248) result += LETTERS[byte % LETTERS.length];
		}
		return result;
	}

	function kind() {
		if (/iPhone/.test(navigator.userAgent)) return "iPhone";
		// An iPad says it is a Mac, but a Mac has no touch screen.
		if (/iPad/.test(navigator.userAgent) || (/Macintosh/.test(navigator.userAgent) && navigator.maxTouchPoints > 1)) return "iPad";
		return /Android/.test(navigator.userAgent) ? "Android device" : "computer";
	}

	// --- The online save ---

	// null if there is no shelter with this code. Throws without a connection.
	async function download(code) {
		const answer = await fetch(`${SERVER}/shelters/${code}`, { cache: "no-store", signal: AbortSignal.timeout(20000) });
		if (answer.status === 404) return null;
		if (!answer.ok) throw new Error(`Online save: ${answer.status}`);
		return answer.json();
	}

	// Uploads this device's shelter, unless the online one is no longer the version this device last had.
	// True if it went, false if the online one had changed. Throws without a connection.
	async function upload() {
		game("save");
		const save = text(SAVE);
		// Trying the same shelter again keeps its id, so it is recognised if an earlier try did arrive.
		const push = link.push && !link.touched ? link.push : random(8);
		const seen = { ...link.seen, [link.id]: push };
		const to = link;
		link.push = push;
		link.touched = false;
		keepLink();
		const body = JSON.stringify({ base: link.base, save, seen, by: link.id, device: kind() });
		// Sent as plain text, because the browser would ask permission first for JSON, and a closing page has no time for that.
		const answer = await fetch(`${SERVER}/shelters/${link.code}`, {
			method: "POST",
			body,
			headers: { "Content-Type": "text/plain" },
			keepalive: new Blob([body]).size < KEEPALIVE_MOST,
			signal: AbortSignal.timeout(20000),
		});
		if (answer.ok) {
			to.base = (await answer.json()).version;
			to.seen = seen;
			if (to === link) keepLink();
			savedAt = Date.now();
			return true;
		}
		if (answer.status === 409) return false;
		throw new Error(`Online save: ${answer.status}`);
	}

	// Brings this device and the online save together. One at a time; a request meanwhile runs afterwards.
	async function sync(send) {
		if (!link || !game || asking || outdated) return;
		if (busy) {
			again = again || send;
			return;
		}
		busy = true;
		try {
			if (!(send && unsent() && (await upload()))) await look();
			trouble = false;
		} catch (e) {
			// No connection, most likely. Tried again soon.
			trouble = true;
		} finally {
			busy = false;
			show();
			if (again) {
				again = false;
				sync(true);
			}
		}
	}

	async function look() {
		const current = link;
		// Taps made while waiting for the answer don't count: the shelter they were made in may be an old one.
		const touched = link.touched;
		const online = await download(link.code);
		if (current !== link) return;
		if (!online) {
			link.base = null;
			if (!(await upload())) throw new Error("Online save: changed meanwhile");
			return;
		}
		if (online.version === link.base) {
			if (!unsent()) savedAt = Date.now();
			return;
		}
		if (online.by === link.id) {
			// This device's own upload, whose answer never arrived. Anything newer here follows with the next one.
			link.base = online.version;
			link.seen = online.seen;
			keepLink();
		} else if (!touched && (online.seen[link.id] ?? null) === link.push) {
			// The other device went on from what this one last had.
			adopt(online);
		} else {
			choose(online);
		}
	}

	// Goes on with the online shelter here.
	function adopt(online) {
		if (!play(online.save, `Your shelter, as you left it on the ${online.device}.`)) {
			outdated = true;
			return false;
		}
		link.base = online.version;
		link.seen = online.seen;
		link.push = online.seen[link.id] ?? null;
		link.touched = false;
		keepLink();
		savedAt = Date.now();
		return true;
	}

	function play(save, words) {
		opened = false;
		game("open", save, words);
		return opened;
	}

	function touched() {
		const idle = Date.now() - lastTouch > IDLE;
		lastTouch = Date.now();
		if (!link || asking) return;
		if (idle) sync(false);
		if (!link.touched) {
			link.touched = true;
			keepLink();
		}
	}

	// --- The box ---

	function about(save) {
		try {
			const { rooms, animals, saved_at } = JSON.parse(save);
			const count = (list, word) => `${list.length} ${word}${list.length === 1 ? "" : "s"}`;
			return `${count(rooms, "room")}, ${count(animals, "animal")}, ${ago(saved_at * 1000)}`;
		} catch (e) {
			return "";
		}
	}

	function ago(time) {
		const minutes = Math.round((Date.now() - time) / 60000);
		if (!time) return "played some time ago";
		if (minutes < 2) return "played just now";
		if (minutes < 60) return `played ${minutes} minutes ago`;
		return `played ${new Date(time).toLocaleString([], { weekday: "short", day: "numeric", month: "short", hour: "numeric", minute: "2-digit" })}`;
	}

	function make(tag, words, clicked) {
		const element = document.createElement(tag);
		element.textContent = words;
		if (tag === "button") {
			element.type = "button";
			element.addEventListener("click", clicked);
		}
		return element;
	}

	function row(...parts) {
		const element = make("div", "");
		element.append(...parts);
		return element;
	}

	function fill(title, ...parts) {
		if (!box) build();
		box.inside.replaceChildren(make("h2", title), ...parts);
		box.cover.hidden = false;
		fit();
	}

	// Both shelters exist and only one can go on.
	function choose(online, isNew = false) {
		asking = true;
		const mine = text(SAVE);
		const chosen = (spare, then) => () => {
			// The other one is only given up once it is safely put aside.
			game("save");
			if (!keep(SPARE, spare())) return say("This browser can't keep a copy of the other shelter, so nothing was changed.");
			asking = false;
			then();
		};
		const here = make("button", "Go on with this one", chosen(() => online.save, () => {
			link.base = online.version;
			link.seen = online.seen;
			link.touched = true;
			keepLink();
			close();
			sync(true);
		}));
		const there = make("button", "Go on with this one", chosen(() => text(SAVE), () => {
			if (adopt(online)) close();
			else home();
		}));
		const option = (name, save, button) => {
			const element = make("article", "");
			element.append(make("strong", name), make("p", about(save)), button);
			return element;
		};
		fill("Which shelter do you want to go on with?",
			make("p", "They are different, and only one can be on all your devices. The other one is put aside on this device, so you can bring it back."),
			option(online.by === link.id ? "Saved online" : `From the ${online.device}`, online.save, there),
			option(`On this ${kind()}`, mine, here),
			row(status(), ...(isNew ? [make("button", "Cancel", () => {
				asking = false;
				forget();
				home();
			})] : [])));
	}

	// What the box shows when it is opened.
	function home(note = "") {
		if (outdated) {
			fill("One shelter on all your devices",
				make("p", "Your shelter was played in a newer version of the game. Close the game here completely and open it again to go on with it."), row(status(), closer()));
			return;
		}
		if (link) {
			const code = make("output", link.code.match(/.{4}/g).join("-"));
			const copy = make("button", "Copy", async () => {
				try {
					await navigator.clipboard.writeText(code.textContent);
					say("Copied.");
				} catch (e) {
					say("Copying didn't work. Please type it over.");
				}
			});
			fill("One shelter on all your devices",
				make("p", "On your other device, open the game and go inside. Then tap Other devices, below the shelter, and type this code:"),
				row(code, copy),
				make("p", "Whoever has the code can play your shelter, so keep it to yourself."),
				...spare(),
				status(note), row(make("button", "Stop sharing", stop), closer()));
			show(note);
			return;
		}
		const typed = document.createElement("input");
		for (const [name, value] of Object.entries({ autocapitalize: "characters", autocorrect: "off", autocomplete: "off", spellcheck: "false", placeholder: "ABCD-EFGH-JKMN", "aria-label": "Code from the other device" })) {
			typed.setAttribute(name, value);
		}
		const form = document.createElement("form");
		const join = make("button", "Use code", () => {});
		join.type = "submit";
		form.append(typed, join);
		form.addEventListener("submit", (event) => {
			event.preventDefault();
			waiting(() => use(typed.value));
		});
		fill("One shelter on all your devices",
			make("p", "Start on the device that has your shelter:"),
			make("button", "Make a code", () => waiting(begin)),
			make("p", "Then type that code here on the other one:"),
			form, ...spare(), row(status(note), closer()));
	}

	function spare() {
		const save = text(SPARE);
		if (!save) return [];
		return [make("button", `Bring back the other shelter (${about(save)})`, () => {
			game("save");
			const current = text(SAVE);
			if (!play(save, "Your other shelter is back.")) return say("That shelter couldn't be opened.");
			keep(SPARE, current);
			if (link) {
				link.touched = true;
				keepLink();
				sync(true);
			}
			close();
		})];
	}

	const closer = () => make("button", "Close", close);

	function status(words = "") {
		const element = make("p", words);
		element.setAttribute("role", "status");
		return element;
	}

	function say(words) {
		const line = box?.inside.querySelector("[role=status]");
		if (line) line.textContent = words;
	}

	function show(note = "") {
		if (!link || asking || !box || box.cover.hidden) return;
		if (outdated) return home();
		say(note || (trouble ? "Not connected. Your shelter is safe on this device and goes online later."
			: savedAt ? "Your shelter is saved online." : "Connecting…"));
	}

	async function waiting(work) {
		const buttons = [...box.inside.querySelectorAll("button")];
		buttons.forEach((button) => (button.disabled = true));
		say("One moment…");
		try {
			await work();
		} catch (e) {
			say("That didn't work. Check your connection and try again.");
		} finally {
			buttons.forEach((button) => (button.disabled = false));
		}
	}

	const newLink = (code) => ({ code, id: random(8), base: null, push: null, seen: {}, touched: false });

	async function begin() {
		link = newLink(random(CODE_LENGTH));
		busy = true;
		try {
			if (!(await upload())) throw new Error("Online save: code taken");
		} catch (e) {
			forget();
			throw e;
		} finally {
			busy = false;
		}
		home();
	}

	async function use(typed) {
		const code = typed.toUpperCase().replace(/[^A-Z0-9]/g, "");
		if (code.length !== CODE_LENGTH || [...code].some((letter) => !LETTERS.includes(letter))) {
			return say("A code has 12 letters and digits. Please check it.");
		}
		const online = await download(code);
		if (!online) return say("There is no shelter with this code. Please check it.");
		game("save");
		link = newLink(code);
		choose(online, true);
	}

	function forget() {
		link = null;
		outdated = false;
		savedAt = 0;
		try {
			localStorage.removeItem(LINK);
		} catch (e) {
			// Then it was never kept either.
		}
	}

	function stop() {
		forget();
		home("This device keeps its own shelter from now on.");
	}

	// The keyboard covers the page without resizing it, so keep to the part that can be seen.
	function fit() {
		const seen = window.visualViewport;
		if (!box || !seen) return;
		box.cover.style.top = `${seen.offsetTop}px`;
		box.cover.style.height = `${seen.height}px`;
	}

	function close() {
		if (asking) return;
		document.activeElement?.blur();
		box.cover.hidden = true;
		document.getElementById("canvas")?.focus();
	}

	function build() {
		const style = document.createElement("style");
		style.textContent = `
			#devices { position: fixed; inset: 0; z-index: 11; display: flex; overflow: auto; touch-action: auto;
				padding: max(12px, env(safe-area-inset-top)) 12px 12px; box-sizing: border-box; background: rgba(20, 14, 12, 0.6);
				font: 17px/1.35 system-ui, sans-serif; color: #f5e9d9; }
			#devices[hidden] { display: none; }
			#devices > div { margin: auto; width: 100%; max-width: 520px; box-sizing: border-box; padding: 16px;
				display: flex; flex-direction: column; gap: 10px; background: #2b1f1a; border-radius: 14px; }
			#devices h2 { margin: 0; font-size: 20px; }
			#devices p { margin: 0; font-size: 16px; }
			#devices div div, #devices form { display: flex; align-items: center; gap: 10px; }
			#devices > div > div [role=status] { flex: 1; font-size: 15px; }
			#devices > div > div { justify-content: flex-end; }
			#devices article { display: flex; flex-direction: column; gap: 6px; padding: 12px; background: #3a2a22; border-radius: 10px; }
			#devices output, #devices input { flex: 1; min-width: 0; min-height: 44px; box-sizing: border-box; padding: 9px 10px;
				font: 600 19px/1.35 ui-monospace, monospace; border: 0; border-radius: 10px; color: #2b1f1a; background: #fbf3e6;
				user-select: text; -webkit-user-select: text; }
			#devices button { min-height: 44px; padding: 6px 16px; font: inherit; color: #faedd9; background: #8a5a34; border: 0; border-radius: 10px; }
			#devices div div button { background: #573f30; }
			#devices button:disabled { opacity: 0.6; }`;
		document.head.append(style);
		const cover = document.createElement("section");
		cover.id = "devices";
		cover.hidden = true;
		const inside = document.createElement("div");
		cover.append(inside);
		document.body.append(cover);
		box = { cover, inside };
		// Keys typed here are not for the game.
		for (const type of ["keydown", "keyup", "keypress"]) {
			cover.addEventListener(type, (event) => {
				event.stopPropagation();
				if (type === "keydown" && event.key === "Escape") close();
			});
		}
		window.visualViewport?.addEventListener("resize", fit);
		window.visualViewport?.addEventListener("scroll", fit);
	}

	window.sanctuaryDevices = {
		// The game's callback understands "save" (write the shelter to this browser now) and "open" (play this one).
		join(callback) {
			game = callback;
			sync(true);
		},
		// How the game answers "open".
		opened() {
			opened = true;
		},
		open() {
			home();
			sync(true);
		},
		// In words, because Godot doesn't get a plain false across.
		state: () => (!SERVER ? "off" : link ? "linked" : "single"),
	};

	if (!SERVER) return;
	const onGame = (event) => event.target?.id === "canvas" && touched();
	window.addEventListener("pointerdown", onGame, true);
	window.addEventListener("keydown", onGame, true);
	document.addEventListener("visibilitychange", () => {
		lastTouch = 0;
		if (!document.hidden || (link && unsent())) sync(true);
	});
	window.addEventListener("pagehide", () => link && unsent() && sync(true));
	window.addEventListener("online", () => sync(true));
	setInterval(() => document.hidden || sync(true), EVERY);
})();
