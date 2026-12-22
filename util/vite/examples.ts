// A component's page, from its examples (plugins/examplesPage.ts serves it and builds it).

interface Declaration {
	"tagName": string;
	"description"?: string;
	"events"?: { "name": string }[];
}

// What of its custom elements manifest the page reads.
export interface Manifest {
	"modules": { "declarations": Declaration[] }[];
}

// Each by what it shows, in the order they're shown in.
export type Examples = Record<string, () => Element>;

// Each example under its name, which is its region's too, with the last event it fired beside it. (The classes are Web
// Awesome's utilities, and do nothing on a page without it.)
export function showExamples({ "modules": [{ "declarations": [{ tagName, description, events = [] }] }] }: Manifest, examples: Examples): void {
	const title = document.createElement("h1");
	const about = document.createElement("p");

	document.title = tagName;
	title.textContent = tagName;
	about.textContent = description ?? "";

	document.body.append(title, about, ...Object.entries(examples).map(function([name, make]) {
		const region = document.createElement("section");
		const row = document.createElement("div");
		const heading = document.createElement("h2");
		const said = document.createElement("output");

		region.className = "wa-stack wa-gap-xs";
		region.setAttribute("aria-label", name);
		row.className = "wa-cluster wa-gap-s";
		heading.className = "wa-heading-s";
		heading.textContent = name;
		said.className = "wa-caption-s";
		row.append(heading, said);
		region.append(row, make());

		for (const { "name": event } of events) {
			// (on its way down, as an event needn't bubble; and only the component's, not one of the same name from inside it)
			region.addEventListener(event, function(fired) {
				const { target, detail } = fired as CustomEvent;

				if ((target as Element).localName === tagName) {
					said.textContent = [event, JSON.stringify(detail ?? undefined)].join(" ").trim();
				}
			}, { "capture": true });
		}

		return region;
	}));
}
