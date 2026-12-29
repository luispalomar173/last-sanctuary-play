// The comment box that opens over the game in a browser. The game calls sanctuaryComments.open(place).
// It is ordinary web page, not Godot, so a phone's own keyboard, autocorrect and dictation work in it.
// Comments go to a Google Form. This page is public, so never put a password or key here.
(() => {
	"use strict";

	// From the form's "Get pre-filled link": .../forms/d/e/<form>/viewform?usp=pp_url&<field>=...
	// If these are emptied, Send opens the phone's share sheet instead.
	const FORM = "1FAIpQLSdLWrd4c5-j_l-Ez7M7go5xa0-AkBX54SeS2GndeuUQw_6fxg";
	const FIELD = "entry.1516065602";
	// scripts/build_web.sh fills this in.
	const BUILD = "6ae137d";

	const COMMENTS = "last-sanctuary/comments";
	const DRAFT = "last-sanctuary/comment-draft";
	const LONGEST = 4000;
	const KEPT = 100;

	let box = null;
	let place = "";
	let sending = null;

	function read(key, fallback) {
		try {
			return JSON.parse(localStorage.getItem(key)) ?? fallback;
		} catch (e) {
			return fallback;
		}
	}

	function write(key, value) {
		try {
			localStorage.setItem(key, JSON.stringify(value));
			return true;
		} catch (e) {
			return false;
		}
	}

	function message(comment) {
		return `${comment.text}\n\n[${comment.place} · version ${comment.build} · ${comment.screen} · ${comment.at}]`;
	}

	async function post(comment) {
		// Google doesn't let the page read its answer, so this only fails when there is no connection.
		await fetch(`https://docs.google.com/forms/d/e/${FORM}/formResponse`, {
			method: "POST",
			mode: "no-cors",
			signal: AbortSignal.timeout(20000),
			body: new URLSearchParams({ [FIELD]: message(comment) }),
		});
	}

	// Sends every comment that is still waiting on this device. A comment is only marked once it has gone.
	function sendWaiting() {
		if (FORM && !sending) {
			sending = sendEach().finally(() => (sending = null));
		}
		return sending;
	}

	async function sendEach() {
		try {
			let next;
			while ((next = read(COMMENTS, []).find((comment) => !comment.sent))) {
				await post(next);
				const marked = read(COMMENTS, []).map((comment) => (comment.at === next.at ? { ...comment, sent: true } : comment));
				if (!write(COMMENTS, marked)) return;
			}
		} catch (e) {
			// No connection. Tried again when it returns, and the next time the game opens.
		}
	}

	async function send() {
		const text = box.text.value.trim();
		if (!text) {
			box.text.focus();
			return;
		}
		const comment = {
			text,
			place,
			build: BUILD,
			screen: `${innerWidth}x${innerHeight}`,
			at: new Date().toISOString(),
			sent: false,
		};
		box.send.disabled = true;
		try {
			if (FORM) {
				if (write(COMMENTS, [...read(COMMENTS, []), comment].slice(-KEPT))) {
					await sendWaiting();
				} else {
					// This browser keeps nothing, so the comment has to go now or stay in the box.
					await post(comment);
					comment.sent = true;
				}
				const kept = read(COMMENTS, []).find((other) => other.at === comment.at);
				finish((kept ?? comment).sent
					? "Sent. Thank you!"
					: "Saved on this device. It will be sent when you're back online.");
			} else {
				await navigator.share({ text: message(comment) });
				write(COMMENTS, [...read(COMMENTS, []), { ...comment, sent: true }].slice(-KEPT));
				finish("Thank you!");
			}
		} catch (e) {
			// Closing the share sheet is a change of mind, not a problem.
			box.note.textContent = e.name === "AbortError" ? "" : "That didn't send. Your comment is still here, so try again.";
		} finally {
			box.send.disabled = false;
		}
	}

	function finish(note) {
		box.text.value = "";
		write(DRAFT, "");
		box.note.textContent = note;
	}

	// The keyboard covers the page without resizing it, so keep to the part that can be seen.
	function fit() {
		const seen = window.visualViewport;
		if (!box || !seen) return;
		box.cover.style.top = `${seen.offsetTop}px`;
		box.cover.style.height = `${seen.height}px`;
	}

	function close() {
		box.text.blur();
		box.cover.hidden = true;
		document.getElementById("canvas")?.focus();
	}

	function build() {
		const style = document.createElement("style");
		style.textContent = `
			#comments { position: fixed; inset: 0; z-index: 10; display: flex; overflow: auto; touch-action: auto;
				padding: max(12px, env(safe-area-inset-top)) 12px 12px; box-sizing: border-box; background: rgba(20, 14, 12, 0.6);
				font: 17px/1.35 system-ui, sans-serif; color: #f5e9d9; }
			#comments[hidden] { display: none; }
			#comments form { margin: auto; width: 100%; max-width: 520px; max-height: 100%; min-height: 130px; box-sizing: border-box;
				padding: 14px; display: flex; flex-direction: column; gap: 10px; background: #2b1f1a; border-radius: 14px; }
			#comments label { font-weight: 600; }
			#comments textarea { flex: 1 1 150px; min-height: 44px; box-sizing: border-box; width: 100%; padding: 10px; resize: none;
				font: inherit; color: #2b1f1a; background: #fbf3e6; border: 0; border-radius: 10px; user-select: text; -webkit-user-select: text; }
			#comments div { display: flex; align-items: center; gap: 10px; }
			#comments p { flex: 1; margin: 0; font-size: 15px; }
			#comments button { min-height: 44px; padding: 0 18px; font: inherit; color: #faedd9; background: #573f30; border: 0; border-radius: 10px; }
			#comments button[type=submit] { background: #8a5a34; }
			#comments button:disabled { opacity: 0.6; }
			@media (max-height: 260px) { #comments label { display: none; } #comments form { padding: 8px; gap: 8px; } }`;
		document.head.append(style);

		const cover = document.createElement("section");
		cover.id = "comments";
		cover.hidden = true;
		cover.innerHTML = `
			<form>
				<label for="comment-text">What would you like changed or added?</label>
				<textarea id="comment-text" maxlength="${LONGEST}"></textarea>
				<div><p role="status"></p><button type="button">Close</button><button type="submit">Send</button></div>
			</form>`;
		document.body.append(cover);
		box = {
			cover,
			text: cover.querySelector("textarea"),
			note: cover.querySelector("p"),
			send: cover.querySelector("[type=submit]"),
		};
		box.text.value = read(DRAFT, "");
		box.text.addEventListener("input", () => {
			write(DRAFT, box.text.value);
			box.note.textContent = "";
		});
		cover.querySelector("form").addEventListener("submit", (event) => {
			event.preventDefault();
			send();
		});
		cover.querySelector("[type=button]").addEventListener("click", close);
		// Keys typed here are not for the game.
		for (const kind of ["keydown", "keyup", "keypress"]) {
			cover.addEventListener(kind, (event) => {
				event.stopPropagation();
				if (kind === "keydown" && event.key === "Escape") close();
			});
		}
		window.visualViewport?.addEventListener("resize", fit);
		window.visualViewport?.addEventListener("scroll", fit);
	}

	window.sanctuaryComments = {
		open(where) {
			if (!box) build();
			place = where;
			box.note.textContent = "";
			box.cover.hidden = false;
			fit();
			box.text.focus();
		},
	};

	window.addEventListener("online", sendWaiting);
	sendWaiting();
})();
