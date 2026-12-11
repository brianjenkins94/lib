import type { Client } from "@opensearch-project/opensearch";
import { log } from "./logger";

// eslint-disable-next-line complexity -- Its defaults are the options a caller may leave out, and splitting them off would only scatter them.
export async function _search(client: Client, { index = undefined, aggs = undefined, range = undefined, filters = undefined, query = {}, scroll = undefined, size = undefined, sort = undefined, "search_after": searchAfter = undefined, _source = undefined, "filter_path": filterPath = undefined, ...options } = {}) {
	range ??= {
		"@timestamp": {
			"gte": new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() - 90)).toISOString(),
			"lt": new Date(Date.UTC(new Date().getUTCFullYear(), new Date().getUTCMonth(), new Date().getUTCDate() + 1)).toISOString()
		}
	};

	const { should = [], must = [], "must_not": mustNot = [], ...fields } = filters;

	filters = {
		"filter": [
			...Object.entries(fields).map(function([key, value]) {
				return {
					"bool": {
						"should": [
							{
								"term": {
									[key + ".keyword"]: value
								}
							},
							{
								"match_phrase": {
									[key]: value
								}
							}
						],
						"minimum_should_match": 1
					}
				};
			}),
			...Object.entries(query).map(function([key, value]) {
				return {
					"match_phrase": {
						[key]: value
					}
				};
			}),
			{
				"range": range
			}
		],
		"should": should,
		"must": must,
		"must_not": mustNot
	};

	const response = await client.search({
		"index": index,
		"_source": _source,
		"filter_path": filterPath,
		"body": {
			...options,
			"aggs": aggs,
			"query": {
				"bool": filters
			},
			"search_after": searchAfter,
			"size": aggs !== undefined
				? 0
				: size,
			"sort": sort
		},
		"scroll": scroll,
		// Debug
		"allow_partial_search_results": false,
		"track_total_hits": true
	});

	const aggregations = response.body.aggregations?.["composite_terms"] ?? response.body.aggregations;
	const hits = response.body["hits"]?.["hits"] ?? [];

	if (aggregations !== undefined) {
		log.info(`Received ${(aggregations["buckets"]?.length) || hits.length} buckets in ${(response.body["took"] / 1000).toFixed(3)}s.`);
	}

	return {
		"response": response,
		"body": response.body,
		"hits": hits
	};
}

function transformFields({ filters, fields }) {
	const TERMS_LIMIT = 10000;

	filters = {
		//"filter": filters,
		"should": [],
		"must": [],
		"must_not": []
	};

	fields = Object.fromEntries(fields.flatMap(function(field) {
		if (typeof field === "object") {
			return Object.entries(field).flatMap(function([key, value]) {
				if (Array.isArray(value)) {
					filters["must"].push({
						"bool": {
							"should": [
								{
									"terms": {
										[`${key}.keyword`]: value
									}
								},
								...value.map((value) => ({
									"match_phrase": { [key]: value }
								}))
							],
							"minimum_should_match": 1
						}
					});

					return [];
				} else if (typeof value === "object") {
					if (Object.keys(value).some((key) => key.startsWith("gt") || key.startsWith("lt"))) {
						filters["must"].push({
							"range": {
								[key]: value
							}
						});

						return [];
					}

					// `{ field: { keyword: false } }` marks a numeric/keywordless field: its
					// composite/terms source uses the bare field name. A numeric field (e.g.
					// `ctxt_status_code`) has no `.keyword` sub-field, so the default
					// `key + ".keyword"` source would make the aggregation fail. `keyword: true`
					// is the explicit form of the default (analyzed string → `.keyword`).
					if (typeof value["keyword"] === "boolean") {
						return [
							[
								key,
								{
									"terms": {
										"field": value["keyword"]
											? key + ".keyword"
											: key,
										"order": "asc"
									}
								}
							]
						];
					}

					return [
						[key, value]
					];
				} else if (typeof value === "string") {
					filters["must"].push(...Object.entries(field).map(function([key, value]) {
						return {
							"bool": {
								"should": [
									{
										"term": {
											[key + ".keyword"]: value
										}
									},
									{
										"match_phrase": { [key]: value }
									}
								],
								"minimum_should_match": 1
							}
						};
					}));

					return [];
				}

				filters["must"].push({
					"bool": {
						"should": [
							{
								"term": {
									[key + ".keyword"]: value
								}
							},
							{
								"match_phrase": { [key]: value }
							}
						],
						"minimum_should_match": 1
					}
				});

				return [
					[
						key,
						{
							"terms": {
								"field": key + ".keyword",
								"order": { "_key": "asc" },
								"size": TERMS_LIMIT
							}
						}
					]
				];
			});
		}

		return [
			[
				field,
				{
					"terms": {
						"field": field + ".keyword",
						"order": "asc" //{ "_key": "asc" },
						//"size": TERMS_LIMIT
					}
				}
			]
		];
	}));

	// <Claude>

	// Detect numeric fields from range filters and strip .keyword suffix
	const numericFields = new Set(
		filters["must"]
			.filter((filter) => filter.range)
			.flatMap((filter) => Object.entries(filter.range)
				.filter(([, bounds]) => Object.values(bounds).some((bound) => typeof bound === "number"))
				.map(([key]) => key))
	);

	for (const [key, value] of Object.entries(fields)) {
		if (numericFields.has(key) && value?.terms?.field?.endsWith(".keyword")) {
			value.terms.field = key;
		}
	}

	// </Claude>

	return {
		"filters": filters,
		"fields": fields
	};
}

// Yields pages of [key, count] entries for a single field
async function *streamFieldBuckets(client: Client, { index, field, value, filters, range, size = 1000, ...options }) {
	let afterKey, buckets;

	do {
		const { body } = await _search(client, {
			...options,
			"index": index,
			"aggs": {
				"composite_terms": {
					//"filter": filter,
					"composite": {
						"size": size,
						"sources": [
							{
								[field]: value
							}
						],
						...(afterKey
							? { "after": afterKey }
							: {})
					}
				}
			},
			"filters": filters,
			"range": range && {
				"@timestamp": range
			}
		});

		({ "aggregations": { "composite_terms": { buckets, "after_key": afterKey } } } = body);

		yield Object.fromEntries(buckets.map(({ "key": { [field]: key }, "doc_count": count }) => [key, count]));
	} while (afterKey !== undefined);
}

export async function *streamUniqueFieldValues(client: Client, { index, range = undefined, /* filters = undefined, filter = undefined, */ fields = undefined, size = 1000, ...options }) {
	let filters;

	({ filters, fields } = transformFields({ "filters": filters, "fields": fields }));

	// For each field, yield tagged pages as they arrive
	for (const [field, value] of Object.entries(fields)) {
		for await (const page of streamFieldBuckets(client, {
			"index": index,
			"field": field,
			"value": value,
			"filters": filters,
			"range": range,
			"size": size,
			...options
		})) {
			yield { "field": field, "page": page };
		}
	}
}

// Returns all of the unique values for each field.
export async function getUniqueFieldValues(client: Client, { index, range = undefined, /* filters = undefined, filter = undefined, */ fields = undefined, size = 1000, ...options }) {
	let filters;

	({ filters, fields } = transformFields({ "filters": filters, "fields": fields }));

	// TODO: Replace with `mapEntries()`
	const results = await Promise.all(Object.entries(fields).map(async function([field, value]) {
		const accumulated: Record<string, number> = {};

		for await (const page of streamFieldBuckets(client, {
			"index": index,
			"field": field,
			"value": value,
			"filters": filters,
			"range": range,
			"size": size,
			...options
		})) {
			for (const [key, count] of Object.entries(page)) {
				accumulated[key] = (accumulated[key] ?? 0) + count;
			}
		}

		return [field, accumulated];
	}));

	return Object.fromEntries(results);
}

// Returns the results that match ALL fields
export async function getUniqueFieldCombinations(client: Client, { index, range = undefined, /* filters = undefined, filter = undefined, */ fields = undefined, size = 1000, ...options }) {
	const results = [];

	let afterKey, filters;

	({ filters, fields } = transformFields({ "filters": undefined, "fields": fields }));

	// Convert transformFields output to composite sources format
	const sources = Object.entries(fields).map(([key, value]) => ({
		[key]: {
			"terms": {
				"field": value.terms.field, // Previously: key
				"order": "asc"
			}
		}
	}));

	do {
		let buckets;

		const { body } = await _search(client, {
			...options,
			"index": index,
			"aggs": {
				"composite_terms": {
					//"filter": filter,
					"composite": {
						"size": size,
						"sources": sources,
						...(afterKey
							? { "after": afterKey }
							: {})
					}
				}
			},
			"filters": filters,
			"range": range && {
				"@timestamp": range
			}
		});

		({ "aggregations": { "composite_terms": { buckets, "after_key": afterKey } } } = body);

		results.push(...buckets.map(({ key, "doc_count": count }) => ({ ...key, "doc_count": count })));

		// A page shorter than `size` is composite's own signal that there are no more buckets — stop
		// WITHOUT issuing the `after`-paginated next request. This both saves a round-trip and avoids a
		// cross-index gotcha: a numeric composite source (`{ field: { keyword: false } }`) puts a number
		// into `after_key`, and on any shard where that field is UNMAPPED the source is treated as a
		// keyword, so the numeric `after` value is rejected ("expected string, got Integer"). Not sending
		// the doomed page-2 request sidesteps it whenever the results fit in one page.
		if (buckets.length < size) {
			break;
		}
	} while (afterKey !== undefined);

	return results;
}

export async function *streamSearch(client: Client, { index = undefined, range = undefined, /* filters = undefined, */ fields = undefined, size = 1000, ...options } = {}) {
	let filters;

	({ filters, fields } = transformFields({ "filters": filters, "fields": fields }));

	const sort = [
		{ "@timestamp": "asc" }
	];

	let searchAfter;

	do {
		const { body, hits } = await _search(client, {
			...options,
			"index": index,
			"filters": filters,
			"range": range && {
				"@timestamp": range
			},
			"sort": sort,
			"search_after": searchAfter,
			"_source": Object.keys(fields),
			"filter_path": [
				"took",
				"hits.hits.sort",
				...Object.keys(fields).map((field) => "hits.hits._source." + field)
			],
			"size": size
		});

		if (hits.length === 0) {
			break;
		}

		log.info(`Received ${hits.length} buckets in ${(body["took"] / 1000).toFixed(3)}s.`);

		yield hits;

		searchAfter = hits.at(-1).sort;
	} while (true);
}

export async function *streamScrollSearch(client: Client, { index = undefined, range = undefined, /* filters = undefined, */ fields = undefined, scroll = "2m", size = 1000, ...options } = {}) {
	let filters;

	({ filters, fields } = transformFields({ "filters": filters, "fields": fields }));

	// Preflight

	const preflight = await _search(client, {
		...options,
		"index": index,
		"filters": filters,
		"range": range && {
			"@timestamp": range
		},
		"size": 1
	});

	if (preflight.body["hits"]["hits"].length === 0) {
		return;
	}

	let { "body": { "_scroll_id": scrollId, took }, hits } = await _search(client, {
		...options,
		"index": index,
		"filters": filters,
		"range": range && {
			"@timestamp": range
		},
		"sort": [
			{ "_doc": "asc" }
		],
		"_source": Object.keys(fields),
		"filter_path": [
			"_scroll_id",
			"took",
			...Object.keys(fields).map((field) => "hits.hits._source." + field)
		],
		"scroll": scroll,
		"size": size
	});

	if (hits.length > 0) {
		log.info(`Received ${hits.length} buckets in ${(took / 1000).toFixed(3)}s.`);

		yield hits;
	}

	while (hits.length > 0) {
		const response = await client.transport.request({
			"method": "POST",
			"path": "/_search/scroll",
			"querystring": "filter_path=_scroll_id,took," + Object.keys(fields).map((field) => "hits.hits._source." + field).join(","),
			"body": {
				"scroll": scroll,
				"scroll_id": scrollId
			}
		});

		scrollId = response.body["_scroll_id"];
		hits = response.body["hits"]?.["hits"] ?? [];

		const aggregations: Record<string, { "buckets": unknown[] }> = response.body?.aggregations ?? {};
		const bucketCount = Object.values(aggregations).reduce((count, { buckets }) => count + buckets.length, 0) || hits.length;

		log.info(`Received ${bucketCount} buckets in ${(response.body["took"] / 1000).toFixed(3)}s.`);

		if (hits.length > 0) {
			yield hits;
		}
	}

	try {
		await client.transport.request({
			"method": "DELETE",
			"path": "/_search/scroll",
			"body": {
				"scroll_id": scrollId
			}
		});
	} catch (error) {
		console.warn(error["name"] + ": " + error["message"]);
	}
}

export async function scrollSearch(client: Client, { index = undefined, range = undefined, /* filters = undefined, */ fields = undefined, scroll = "2m", size = 1000, ...options } = {}) {
	const results = [];

	for await (const hits of streamScrollSearch(client, {
		"index": index,
		"range": range,
		/* filters = undefined, */
		"fields": fields,
		"scroll": scroll,
		"size": size,
		...options
	})) {
		results.push(...hits);
	}

	return results;
}

// Returns the min and max of a numeric/date field over the (optionally filtered) window.
// `min`/`max` are the raw agg values (epoch millis for a date field); `minString`/`maxString`
// are the `value_as_string` forms when the mapping provides them. `fields` accepts the same
// spec array as the search helpers (used only to build the filter here). Handy for finding the
// oldest document, e.g. `fieldBounds(client, { index, field: "@timestamp", range })`.
export async function fieldBounds(client: Client, { index = undefined, field = "@timestamp", range = undefined, fields = [], ...options } = {}) {
	const { filters } = transformFields({ "filters": undefined, "fields": fields });

	const { body } = await _search(client, {
		...options,
		"index": index,
		"aggs": {
			"min_value": {
				"min": { "field": field }
			},
			"max_value": {
				"max": { "field": field }
			}
		},
		"filters": filters,
		"range": range && {
			"@timestamp": range
		}
	});

	const aggregations = body["aggregations"] ?? {};

	return {
		"min": aggregations["min_value"]?.["value"] ?? null,
		"max": aggregations["max_value"]?.["value"] ?? null,
		"minString": aggregations["min_value"]?.["value_as_string"],
		"maxString": aggregations["max_value"]?.["value_as_string"]
	};
}

// eslint-disable-next-line ts/require-await -- It's exported as async, and a caller may await it or call .then on what it returns.
export async function poll(client: Client, { index = undefined, /* filters = undefined, */ ...options }) {
	let lastSort;

	async function tick() {
		const range = lastSort
			? undefined
			: {
					"@timestamp": { "gte": "now-5m" }
				};

		const { hits } = await _search(client, {
			...options,
			"index": index,
			//"filters": filters,
			"range": range,
			"sort": [
				{ "@timestamp": "asc" },
				{ "_id": "asc" }
			],
			"search_after": lastSort
		});

		for (const hit of hits) {
			log.debug("hit", { "hit": hit });

			// Record sort values for search_after
			if (hit.sort?.length === 2) {
				lastSort = [hit.sort[0], hit.sort[1]];
			}
		}

		setTimeout(tick, 5000);
	}

	// eslint-disable-next-line ts/no-floating-promises -- poll returns at once, and each tick schedules the next on its own.
	tick();
}
