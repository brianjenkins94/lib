import type { Manifest } from "./examples";

// A page to look through a folder's components on (plugins/componentPages.ts serves it and builds it, with what of Web
// Awesome it's made of): each one's own page to try, at any width, light or dark, with its examples and what it takes.

export interface Component {
	// Its folder's name, which is its page's address from here. One that's further in, as patterns/app/comments is, isn't a
	// component: it's listed under where it's in.
	"name": string;
	"manifest"?: Manifest;
	// What its page is made from.
	"source": { "name": string; "text": string };
}

interface Member {
	"name": string;
	"description"?: string;
}

const KINDS = {
	"attributes": "Attributes",
	"slots": "Slots",
	"events": "Events"
};

// (room for what opens over a short page, like a menu)
const LEAST_HEIGHT = 360;
// The widths a drag stops at: a phone's (380), a side panel's (600), and all there is. Half the divider's 4 px comes out of
// the page.
const STOPS = "382px 602px 100%";

function make<Tag extends keyof HTMLElementTagNameMap>(tag: Tag, className: string, ...children: (Node | string)[]): HTMLElementTagNameMap[Tag];
function make(tag: string, className: string, ...children: (Node | string)[]): HTMLElement;
function make(tag: string, className: string, ...children: (Node | string)[]) {
	const element = document.createElement(tag);

	element.className = className;
	element.append(...children);

	return element;
}

// A page in a frame that's dragged narrower, and is as tall as what's in it.
function framed(told: (width: number) => void) {
	const page = make("iframe", "");
	const panel = make("wa-split-panel", "", page);
	const widths = new ResizeObserver(() => { told(page.offsetWidth); });
	let heights: ResizeObserver;

	const fit = () => {
		const { contentDocument } = page;

		// (it may be on its way to another page)
		if ((contentDocument?.body ?? null) !== null && contentDocument.defaultView !== null) {
			const { top, bottom } = contentDocument.body.getBoundingClientRect();
			const { scrollY } = contentDocument.defaultView;

			// (its margin, above and below)
			page.height = String(Math.max(LEAST_HEIGHT, Math.ceil(bottom + scrollY + top + scrollY)));
		}
	};

	page.slot = "start";
	page.width = "100%";
	page.height = String(LEAST_HEIGHT);
	page.setAttribute("frameborder", "0");
	page.addEventListener("load", function() {
		heights?.disconnect();
		// (the page's own observer, since one can't tell two documents' sizes in one round)
		heights = new page.contentDocument.defaultView.ResizeObserver(() => { requestAnimationFrame(fit); });
		heights.observe(page.contentDocument.body);
	});
	panel.setAttribute("position", "100");
	panel.setAttribute("snap", STOPS);
	// (the page would take the pointer from a drag that crosses it)
	panel.addEventListener("pointerdown", function() {
		const over = new AbortController();
		const done = () => {
			page.inert = false;
			over.abort();
		};

		page.inert = true;
		window.addEventListener("pointerup", done, { "signal": over.signal });
		window.addEventListener("pointercancel", done, { "signal": over.signal });
	});
	widths.observe(page);

	return { "panel": panel, "page": page };
}

// What an element takes and fires: a table of each kind it has any of.
function tables({ "modules": [{ "declarations": [declaration] }] }: Manifest) {
	return Object.entries(KINDS).filter(([kind]) => (declaration[kind] ?? []).length > 0).map(function([kind, says]) {
		const table = make("table", "");

		table.createCaption().textContent = says;
		table.caption.className = "wa-heading-s wa-text-start";

		for (const { name, description = "" } of declaration[kind] as Member[]) {
			const row = table.insertRow();
			// (the slot everything without one goes in)
			const head = make("th", "wa-text-start", make("code", "", name === ""
				? "(default)"
				: name));

			head.scope = "row";
			row.append(head);
			// (a name in backticks is code)
			row.insertCell().append(...description.split("`").map((text, at) => (at % 2 === 0
				? text
				: make("code", "", text))));
		}

		return table;
	});
}

// The one the address names is shown, or the first.
export function showComponents(components: Component[]): void {
	const system = window.matchMedia("(prefers-color-scheme: dark)");
	const width = make("span", "wa-caption-s");
	const dark = make("wa-switch", "", "Dark") as HTMLElement & { "checked": boolean };
	const alone = make("a", "wa-font-size-s", "Open by itself");
	const source = make("wa-details", "");
	const about = make("div", "wa-stack wa-gap-l");
	const { panel, page } = framed(function(at) { width.textContent = String(at) + " px"; });

	const links = components.map(function({ name }) {
		const link = make("wa-button", "", name.slice(name.lastIndexOf("/") + 1));

		link.setAttribute("href", "#" + name);
		link.setAttribute("size", "s");

		return link;
	});

	const show = () => {
		const chosen = components.find(({ name }) => location.hash === "#" + name) ?? components[0];

		// (by its file's name, as not every host has a folder's address answer with it)
		const at = chosen.name + "/index.html";

		for (const [index, link] of links.entries()) {
			link.setAttribute("appearance", components[index] === chosen
				? "filled"
				: "plain");
		}

		document.title = chosen.name + " · Components";
		page.title = chosen.name;
		// (not by its src, which would add a step to the history for Back to go through)
		page.contentWindow.location.replace(new URL(at, document.baseURI));
		alone.href = at;
		source.setAttribute("summary", chosen.source.name);
		source.replaceChildren(make("pre", "", make("code", "", chosen.source.text)));
		about.replaceChildren(...chosen.manifest === undefined
			? []
			: tables(chosen.manifest));
	};

	// (a page's prefers-color-scheme is its frame's color-scheme, which Web Awesome's mode classes set)
	const light = () => {
		page.className = dark.checked
			? "wa-dark"
			: "wa-light";
	};
	const follow = () => {
		document.documentElement.classList.toggle("wa-dark", system.matches);
		dark.checked = system.matches;
		light();
	};

	dark.setAttribute("size", "s");
	dark.addEventListener("change", light);
	alone.target = "_blank";
	system.addEventListener("change", follow);
	window.addEventListener("hashchange", function() {
		show();
		// (its link may be far down the list)
		window.scrollTo(0, 0);
	});

	const list = make("nav", "wa-stack wa-gap-2xs wa-align-items-start", make("h1", "wa-heading-l", "Components"), ...links.filter((_, at) => !components[at].name.includes("/")));
	const places = Map.groupBy(components.filter(({ name }) => name.includes("/")), ({ name }) => name.slice(0, name.lastIndexOf("/")));

	for (const [place, inside] of places) {
		const group = make("wa-details", "wa-align-self-stretch", make("div", "wa-stack wa-gap-2xs wa-align-items-start", ...inside.map((each) => links[components.indexOf(each)])));

		group.setAttribute("summary", place.replaceAll("/", ": "));
		group.setAttribute("appearance", "plain");
		group.toggleAttribute("open", inside.some(({ name }) => location.hash === "#" + name));
		list.append(group);
	}

	list.setAttribute("aria-label", "Components");
	document.body.className = "wa-flank wa-gap-xl wa-align-items-start";
	document.body.style.padding = "var(--wa-space-l)";
	document.body.append(list, make("main", "wa-stack wa-gap-l", make("div", "wa-stack wa-gap-xs", panel, make("div", "wa-split", width, make("div", "wa-cluster", alone, dark))), source, about));
	follow();
	show();
}
