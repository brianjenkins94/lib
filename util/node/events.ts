// Copyright Joyent, Inc. and other Node contributors.
//
// Permission is hereby granted, free of charge, to any person obtaining a
// copy of this software and associated documentation files (the
// "Software"), to deal in the Software without restriction, including
// without limitation the rights to use, copy, modify, merge, publish,
// distribute, sublicense, and/or sell copies of the Software, and to permit
// persons to whom the Software is furnished to do so, subject to the
// following conditions:
//
// The above copyright notice and this permission notice shall be included
// in all copies or substantial portions of the Software.
//
// THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS
// OR IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF
// MERCHANTABILITY, FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN
// NO EVENT SHALL THE AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM,
// DAMAGES OR OTHER LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR
// OTHERWISE, ARISING FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE
// USE OR OTHER DEALINGS IN THE SOFTWARE.

// SOURCE: https://github.com/nodejs/node/blob/v24.23.0/lib/events.js

import {
	AbortError,
	ErrInvalidArgType,
	ErrUnhandledError,
	genericNodeError,
	inspect,
	isEntry,
	kEmptyObject,
	spliceOne,
	SymbolDispose,
	validateAbortSignal,
	validateBoolean,
	validateFunction,
	validateInteger,
	validateNumber,
	validateObject
} from "./internal";

const kRejection = Symbol.for("nodejs.rejection");
const kCapture = Symbol("kCapture");
const kErrorMonitor = Symbol("events.errorMonitor");
const kShapeMode = Symbol("shapeMode");
const kEmitting = Symbol("events.emitting");
const kMaxEventTargetListeners = Symbol("events.maxEventTargetListeners");
const kMaxEventTargetListenersWarned = Symbol("events.maxEventTargetListenersWarned");
const kWatermarkData = Symbol.for("nodejs.watermarkData");
const AsyncIteratorPrototype = Object.getPrototypeOf(Object.getPrototypeOf(async function *() {}).prototype);

let maxListeners = 10;

// (a browser's EventTarget keeps its listeners where nothing can read them)
const isEventTarget = (target) => typeof EventTarget === "function" && target instanceof EventTarget;

export function addAbortListener(signal, listener) {
	if (signal === undefined) {
		throw new ErrInvalidArgType("signal", "AbortSignal", signal);
	}

	validateAbortSignal(signal, "signal");
	validateFunction(listener, "listener");

	let removeEventListener;

	if (signal.aborted === true) {
		queueMicrotask(() => listener());
	} else {
		signal.addEventListener("abort", listener, { "once": true });
		removeEventListener = function() {
			signal.removeEventListener("abort", listener);
		};
	}

	return {
		[SymbolDispose]: function() {
			removeEventListener?.();
		}
	};
}

// (a function, as Node's is, so a class written before ES2015 can call it on itself)
export function EventEmitter(opts) {
	EventEmitter.init.call(this, opts);
}

EventEmitter.EventEmitter = EventEmitter;
EventEmitter.usingDomains = false;
EventEmitter.captureRejectionSymbol = kRejection;
EventEmitter.errorMonitor = kErrorMonitor;

Object.defineProperty(EventEmitter, "captureRejections", {
	"get": function() {
		return EventEmitter.prototype[kCapture];
	},
	"set": function(value) {
		validateBoolean(value, "EventEmitter.captureRejections");
		EventEmitter.prototype[kCapture] = value;
	},
	"enumerable": true
});

Object.defineProperty(EventEmitter.prototype, kCapture, {
	"value": false,
	"writable": true,
	"enumerable": false
});

EventEmitter.prototype._events = undefined;
EventEmitter.prototype._eventsCount = 0;
EventEmitter.prototype._maxListeners = undefined;

Object.defineProperty(EventEmitter, "defaultMaxListeners", {
	"enumerable": true,
	"get": function() {
		return maxListeners;
	},
	"set": function(value) {
		validateNumber(value, "defaultMaxListeners", 0);
		maxListeners = value;
	}
});

Object.defineProperties(EventEmitter, {
	"kMaxEventTargetListeners": { "value": kMaxEventTargetListeners },
	"kMaxEventTargetListenersWarned": { "value": kMaxEventTargetListenersWarned }
});

export function setMaxListeners(count = maxListeners, ...eventTargets) {
	validateNumber(count, "setMaxListeners", 0);

	if (eventTargets.length === 0) {
		maxListeners = count;

		return;
	}

	for (const target of eventTargets) {
		if (isEventTarget(target)) {
			target[kMaxEventTargetListeners] = count;
			target[kMaxEventTargetListenersWarned] = false;
		} else if (typeof target.setMaxListeners === "function") {
			target.setMaxListeners(count);
		} else {
			throw new ErrInvalidArgType("eventTargets", ["EventEmitter", "EventTarget"], target);
		}
	}
}

EventEmitter.setMaxListeners = setMaxListeners;

EventEmitter.init = function(opts) {
	if (this._events === undefined || this._events === Object.getPrototypeOf(this)._events) {
		this._events = { "__proto__": null };
		this._eventsCount = 0;
		this[kShapeMode] = false;
	} else {
		this[kShapeMode] = true;
	}

	this._maxListeners ||= undefined;

	if (opts?.captureRejections !== undefined && opts.captureRejections !== false) {
		validateBoolean(opts.captureRejections, "options.captureRejections");
		this[kCapture] = Boolean(opts.captureRejections);
	} else {
		this[kCapture] = EventEmitter.prototype[kCapture];
	}
};

function addCatch(emitter, promise, type, args) {
	if (emitter[kCapture] !== true) {
		return;
	}

	try {
		const { then } = promise;

		if (typeof then === "function") {
			then.call(promise, undefined, function(error) {
				// (later than the promise's own rejection handlers, as Node's process.nextTick is)
				queueMicrotask(() => {
					emitUnhandledRejectionOrErr(emitter, error, type, args);
				});
			});
		}
	} catch (error) {
		emitter.emit("error", error);
	}
}

function emitUnhandledRejectionOrErr(emitter, error, type, args) {
	if (typeof emitter[kRejection] === "function") {
		emitter[kRejection](error, type, ...args);
	} else {
		const previous = emitter[kCapture];

		try {
			emitter[kCapture] = false;
			emitter.emit("error", error);
		} finally {
			emitter[kCapture] = previous;
		}
	}
}

EventEmitter.prototype.setMaxListeners = function setMaxListeners(count) {
	validateNumber(count, "setMaxListeners", 0);
	this._maxListeners = count;

	return this;
};

function _getMaxListeners(emitter) {
	return emitter._maxListeners === undefined
		? maxListeners
		: emitter._maxListeners;
}

EventEmitter.prototype.getMaxListeners = function getMaxListeners() {
	return _getMaxListeners(this);
};

function getUnhandledErrorException(args) {
	const [error] = args;

	if (error instanceof Error) {
		return error;
	}

	let described;

	try {
		described = inspect(error);
	} catch {
		described = error;
	}

	const unhandled = new ErrUnhandledError(described);

	unhandled.context = error;

	return unhandled;
}

EventEmitter.prototype.emit = function emit(type, ...args) {
	let doError = type === "error";
	const events = this._events;

	if (events !== undefined) {
		if (doError && events[kErrorMonitor] !== undefined) {
			this.emit(kErrorMonitor, ...args);
		}

		doError &&= events.error === undefined;
	} else if (!doError) {
		return false;
	}

	if (doError) {
		throw getUnhandledErrorException(args); // Unhandled 'error' event
	}

	const handler = events[type];

	if (handler === undefined) {
		return false;
	}

	if (typeof handler === "function") {
		const result = Reflect.apply(handler, this, args);

		if (result !== undefined && result !== null) {
			addCatch(this, result, type, args);
		}
	} else {
		handler[kEmitting] += 1;

		try {
			for (const listener of handler) {
				const result = Reflect.apply(listener, this, args);

				if (result !== undefined && result !== null) {
					addCatch(this, result, type, args);
				}
			}
		} finally {
			handler[kEmitting] -= 1;
		}
	}

	return true;
};

function warnMaxListenersExceeded(target, type, existing, max) {
	existing.warned = true;

	const warning = genericNodeError(`Possible EventEmitter memory leak detected. ${existing.length} ${String(type)} listeners added to ${String(target.constructor?.name ?? target)}. MaxListeners is ${max}. Use emitter.setMaxListeners() to increase limit`, {
		"name": "MaxListenersExceededWarning",
		"emitter": target,
		"type": type,
		"count": existing.length
	});
	const process = Reflect.get(globalThis, "process");

	if (typeof process?.emitWarning === "function") {
		process.emitWarning(warning);
	} else {
		console.warn(warning);
	}
}

function _addListener(target, type, listener, prepend) {
	validateFunction(listener, "listener");

	let events = target._events;
	let existing;

	if (events === undefined) {
		events = { "__proto__": null };
		target._events = events;
		target._eventsCount = 0;
	} else {
		// (before it's added, so a newListener listener isn't told of itself)
		if (events.newListener !== undefined) {
			target.emit("newListener", type, listener.listener ?? listener);
			events = target._events;
		}

		existing = events[type];
	}

	if (existing === undefined) {
		events[type] = listener;
		target._eventsCount += 1;
	} else {
		if (typeof existing === "function") {
			existing = prepend
				? [listener, existing]
				: [existing, listener];
			existing[kEmitting] = 0;
			events[type] = existing;
		} else {
			existing = ensureMutableListenerArray(events, type, existing);

			if (prepend) {
				existing.unshift(listener);
			} else {
				existing.push(listener);
			}
		}

		const max = _getMaxListeners(target);

		if (max > 0 && existing.length > max && existing.warned !== true) {
			warnMaxListenersExceeded(target, type, existing, max);
		}
	}

	return target;
}

EventEmitter.prototype.addListener = function addListener(type, listener) {
	return _addListener(this, type, listener, false);
};

EventEmitter.prototype.on = EventEmitter.prototype.addListener;

EventEmitter.prototype.prependListener = function prependListener(type, listener) {
	return _addListener(this, type, listener, true);
};

function _onceWrap(target, type, listener) {
	let fired = false;

	function wrapper(...args) {
		if (fired) {
			return undefined;
		}

		fired = true;
		target.removeListener(type, wrapper);

		return Reflect.apply(listener, target, args);
	}

	wrapper.listener = listener;

	return wrapper;
}

EventEmitter.prototype.once = function once(type, listener) {
	validateFunction(listener, "listener");
	this.on(type, _onceWrap(this, type, listener));

	return this;
};

EventEmitter.prototype.prependOnceListener = function prependOnceListener(type, listener) {
	validateFunction(listener, "listener");
	this.prependListener(type, _onceWrap(this, type, listener));

	return this;
};

EventEmitter.prototype.removeListener = function removeListener(type, listener) {
	validateFunction(listener, "listener");

	const events = this._events;

	if (events === undefined) {
		return this;
	}

	let list = events[type];

	if (list === undefined) {
		return this;
	}

	if (list === listener || list.listener === listener) {
		this._eventsCount -= 1;

		if (this[kShapeMode] === true) {
			events[type] = undefined;
		} else if (this._eventsCount === 0) {
			this._events = { "__proto__": null };
		} else {
			delete events[type];
		}

		if (events.removeListener !== undefined) {
			this.emit("removeListener", type, list.listener ?? listener);
		}
	} else if (typeof list !== "function") {
		list = ensureMutableListenerArray(events, type, list);

		let position = -1;

		for (let index = list.length - 1; index >= 0; index--) {
			if (list[index] === listener || list[index].listener === listener) {
				position = index;
				break;
			}
		}

		if (position < 0) {
			return this;
		}

		if (position === 0) {
			list.shift();
		} else {
			spliceOne(list, position);
		}

		if (list.length === 1) {
			[events[type]] = list;
		}

		if (events.removeListener !== undefined) {
			this.emit("removeListener", type, listener);
		}
	}

	return this;
};

EventEmitter.prototype.off = EventEmitter.prototype.removeListener;

EventEmitter.prototype.removeAllListeners = function removeAllListeners(...types) {
	const events = this._events;

	if (events === undefined) {
		return this;
	}

	const [type] = types;

	if (events.removeListener === undefined) {
		if (types.length === 0) {
			this._events = { "__proto__": null };
			this._eventsCount = 0;
		} else if (events[type] !== undefined) {
			this._eventsCount -= 1;

			if (this._eventsCount === 0) {
				this._events = { "__proto__": null };
			} else {
				delete events[type];
			}
		}

		this[kShapeMode] = false;

		return this;
	}

	if (types.length === 0) {
		for (const key of Reflect.ownKeys(events)) {
			if (key !== "removeListener") {
				this.removeAllListeners(key);
			}
		}

		this.removeAllListeners("removeListener");
		this._events = { "__proto__": null };
		this._eventsCount = 0;
		this[kShapeMode] = false;

		return this;
	}

	const listeners = events[type];

	if (typeof listeners === "function") {
		this.removeListener(type, listeners);
	} else if (listeners !== undefined) {
		// (last in, first out)
		for (let index = listeners.length - 1; index >= 0; index--) {
			this.removeListener(type, listeners[index]);
		}
	}

	return this;
};

function _listeners(target, type, unwrap) {
	const listener = target._events?.[type];

	if (listener === undefined) {
		return [];
	}

	if (typeof listener === "function") {
		return unwrap
			? [listener.listener ?? listener]
			: [listener];
	}

	return unwrap
		? listener.map((each) => (typeof each.listener === "function"
				? each.listener
				: each))
		: [...listener];
}

EventEmitter.prototype.listeners = function listeners(type) {
	return _listeners(this, type, true);
};

EventEmitter.prototype.rawListeners = function rawListeners(type) {
	return _listeners(this, type, false);
};

EventEmitter.prototype.listenerCount = function listenerCount(type, listener) {
	const listening = this._events?.[type];

	if (typeof listening === "function") {
		if (listener !== undefined && listener !== null) {
			return listener === listening || listener === listening.listener
				? 1
				: 0;
		}

		return 1;
	}

	if (listening !== undefined) {
		if (listener !== undefined && listener !== null) {
			return listening.filter((each) => each === listener || each.listener === listener).length;
		}

		return listening.length;
	}

	return 0;
};

EventEmitter.prototype.eventNames = function eventNames() {
	if (this._eventsCount === 0) {
		return [];
	}

	// (a listener removed in shape mode leaves its key, undefined)
	return Reflect.ownKeys(this._events).filter((key) => this._events[key] !== undefined);
};

function ensureMutableListenerArray(events, type, handler) {
	if (handler[kEmitting] > 0) {
		const copy: unknown[] & { "warned"?: boolean } = [...handler];

		copy[kEmitting] = 0;

		if (handler.warned === true) {
			copy.warned = true;
		}

		events[type] = copy;

		return copy;
	}

	return handler;
}

export function getEventListeners(emitterOrTarget, type) {
	if (typeof emitterOrTarget.listeners === "function") {
		return emitterOrTarget.listeners(type);
	}

	if (isEventTarget(emitterOrTarget)) {
		throw new Error("Not yet implemented.");
	}

	throw new ErrInvalidArgType("emitter", ["EventEmitter", "EventTarget"], emitterOrTarget);
}

export function getMaxListeners(emitterOrTarget) {
	if (typeof emitterOrTarget?.getMaxListeners === "function") {
		return _getMaxListeners(emitterOrTarget);
	}

	if (typeof emitterOrTarget?.[kMaxEventTargetListeners] === "number") {
		return emitterOrTarget[kMaxEventTargetListeners];
	}

	throw new ErrInvalidArgType("emitter", ["EventEmitter", "EventTarget"], emitterOrTarget);
}

export function listenerCount(emitterOrTarget, type) {
	if (typeof emitterOrTarget.listenerCount === "function") {
		return emitterOrTarget.listenerCount(type);
	}

	if (isEventTarget(emitterOrTarget)) {
		throw new Error("Not yet implemented.");
	}

	throw new ErrInvalidArgType("emitter", ["EventEmitter", "EventTarget"], emitterOrTarget);
}

function eventTargetAgnosticRemoveListener(emitter, name, listener, flags = undefined) {
	if (typeof emitter.removeListener === "function") {
		emitter.removeListener(name, listener);
	} else if (typeof emitter.removeEventListener === "function") {
		emitter.removeEventListener(name, listener, flags);
	} else {
		throw new ErrInvalidArgType("emitter", "EventEmitter", emitter);
	}
}

function eventTargetAgnosticAddListener(emitter, name, listener, flags = undefined) {
	if (typeof emitter.on === "function") {
		if (flags?.once === true) {
			emitter.once(name, listener);
		} else {
			emitter.on(name, listener);
		}
	} else if (typeof emitter.addEventListener === "function") {
		emitter.addEventListener(name, listener, flags);
	} else {
		throw new ErrInvalidArgType("emitter", "EventEmitter", emitter);
	}
}

export async function once(emitter, name, options = kEmptyObject) {
	validateObject(options, "options");

	const { signal } = options as { "signal"?: AbortSignal };

	validateAbortSignal(signal, "options.signal");

	if (signal?.aborted === true) {
		throw new AbortError(undefined, { "cause": signal.reason });
	}

	return new Promise(function(resolve, reject) {
		function errorListener(error) {
			emitter.removeListener(name, resolver);

			if (signal !== undefined) {
				eventTargetAgnosticRemoveListener(signal, "abort", abortListener);
			}

			reject(error);
		}

		function resolver(...args) {
			if (typeof emitter.removeListener === "function") {
				emitter.removeListener("error", errorListener);
			}

			if (signal !== undefined) {
				eventTargetAgnosticRemoveListener(signal, "abort", abortListener);
			}

			resolve(args);
		}

		eventTargetAgnosticAddListener(emitter, name, resolver, { "once": true });

		// (an EventTarget's error isn't a Node emitter's 'error', so only an emitter's is listened to)
		if (name !== "error" && typeof emitter.once === "function") {
			emitter.once("error", errorListener);
		}

		function abortListener() {
			eventTargetAgnosticRemoveListener(emitter, name, resolver);
			eventTargetAgnosticRemoveListener(emitter, "error", errorListener);
			reject(new AbortError(undefined, { "cause": signal?.reason }));
		}

		if (signal !== undefined) {
			eventTargetAgnosticAddListener(signal, "abort", abortListener, { "once": true });
		}
	});
}

const createIterResult = (value, done) => ({ "value": value, "done": done });

function listenersController() {
	const listeners = [];

	return {
		"addEventListener": function(emitter, event, handler, flags = undefined) {
			eventTargetAgnosticAddListener(emitter, event, handler, flags);
			listeners.push([emitter, event, handler, flags]);
		},
		"removeAll": function() {
			while (listeners.length > 0) {
				Reflect.apply(eventTargetAgnosticRemoveListener, undefined, listeners.pop());
			}
		}
	};
}

export function on(emitter, event, options = kEmptyObject) {
	validateObject(options, "options");

	const { signal } = options as { "signal"?: AbortSignal };

	validateAbortSignal(signal, "options.signal");

	if (signal?.aborted === true) {
		throw new AbortError(undefined, { "cause": signal.reason });
	}

	// (highWatermark and lowWatermark are their names before Node 20)
	const highWatermark = options["highWaterMark"] ?? options["highWatermark"] ?? Number.MAX_SAFE_INTEGER;

	validateInteger(highWatermark, "options.highWaterMark", 1);

	const lowWatermark = options["lowWaterMark"] ?? options["lowWatermark"] ?? 1;

	validateInteger(lowWatermark, "options.lowWaterMark", 1);

	const unconsumedEvents = [];
	const unconsumedPromises = [];
	let paused = false;
	let error = null;
	let finished = false;

	const { addEventListener, removeAll } = listenersController();
	const abortListenerDisposable = signal === undefined
		? null
		: addAbortListener(signal, abortListener);

	function closeHandler() {
		abortListenerDisposable?.[SymbolDispose]();
		removeAll();
		finished = true;
		paused = false;

		const doneResult = createIterResult(undefined, true);

		while (unconsumedPromises.length > 0) {
			unconsumedPromises.shift().resolve(doneResult);
		}

		return Promise.resolve(doneResult);
	}

	function errorHandler(thrown) {
		if (unconsumedPromises.length === 0) {
			error = thrown;
		} else {
			unconsumedPromises.shift().reject(thrown);
		}

		closeHandler();
	}

	function abortListener() {
		errorHandler(new AbortError(undefined, { "cause": signal?.reason }));
	}

	function eventHandler(value) {
		if (unconsumedPromises.length === 0) {
			unconsumedEvents.push(value);

			if (!paused && unconsumedEvents.length > highWatermark) {
				paused = true;
				emitter.pause();
			}
		} else {
			unconsumedPromises.shift().resolve(createIterResult(value, false));
		}
	}

	const iterator = Object.setPrototypeOf({
		"next": function() {
			if (unconsumedEvents.length > 0) {
				const value = unconsumedEvents.shift();

				if (paused && unconsumedEvents.length < lowWatermark) {
					emitter.resume();
					paused = false;
				}

				return Promise.resolve(createIterResult(value, false));
			}

			// (an error is thrown once, since nothing is listened to after it)
			if (error !== null) {
				const rejected = Promise.reject(error);

				error = null;

				return rejected;
			}

			if (finished) {
				return closeHandler();
			}

			return new Promise(function(resolve, reject) {
				unconsumedPromises.push({ "resolve": resolve, "reject": reject });
			});
		},
		"return": function() {
			return closeHandler();
		},
		"throw": function(thrown) {
			if (!(thrown instanceof Error)) {
				throw new ErrInvalidArgType("EventEmitter.AsyncIterator", "Error", thrown);
			}

			errorHandler(thrown);
		},
		[Symbol.asyncIterator]: function() {
			return this;
		},
		[kWatermarkData]: {
			get "size"() {
				return unconsumedEvents.length;
			},
			get "low"() {
				return lowWatermark;
			},
			get "high"() {
				return highWatermark;
			},
			get "isPaused"() {
				return paused;
			}
		}
	}, AsyncIteratorPrototype);

	addEventListener(emitter, event, function(...args) {
		eventHandler(args);
	});

	if (event !== "error" && typeof emitter.on === "function") {
		addEventListener(emitter, "error", errorHandler);
	}

	for (const closeEvent of options["close"] ?? []) {
		addEventListener(emitter, closeEvent, closeHandler);
	}

	return iterator;
}

// (it runs its listeners in an async_hooks AsyncResource, which a browser hasn't)
export class EventEmitterAsyncResource {
	public constructor() {
		throw new Error("Not yet implemented.");
	}
}

export const { init, usingDomains, captureRejectionSymbol, errorMonitor } = EventEmitter;
export const captureRejections = false;
export const defaultMaxListeners = 10;
export { kMaxEventTargetListeners, kMaxEventTargetListenersWarned };

Object.assign(EventEmitter, {
	"addAbortListener": addAbortListener,
	"once": once,
	"on": on,
	"getEventListeners": getEventListeners,
	"getMaxListeners": getMaxListeners,
	"listenerCount": listenerCount
});

Object.defineProperty(EventEmitter, "EventEmitterAsyncResource", { "value": EventEmitterAsyncResource, "enumerable": true, "configurable": true });

export default EventEmitter;

if (isEntry(import.meta)) {
	// eslint-disable-next-line no-void -- A port's entry check isn't util/env's, which a build turns false: a top-level await here would stay in a bundle, in node:process's import cycle.
	void (async function() {
		const assert: typeof import("node:assert").strict = (await import("node:assert")).strict;
		const node = (await import("node:events")).default;
		const ported = EventEmitter as unknown as typeof node;

		// (each scenario runs on Node's events and on this port, and what each saw must be the same)
		async function alike(scenario: (events: typeof node) => unknown) {
			assert.deepEqual(await scenario(ported), await scenario(node));
		}

		await alike(function(events) {
			const seen = [];
			const emitter = new events.EventEmitter();
			const first = (value) => seen.push(["first", value]);

			emitter.on("data", first);
			emitter.prependListener("data", (value) => seen.push(["prepended", value]));
			emitter.once("data", (value) => seen.push(["once", value]));
			seen.push(emitter.emit("data", 1), emitter.emit("data", 2), emitter.emit("nothing"));
			emitter.off("data", first);
			emitter.emit("data", 3);

			return [
				seen,
				emitter.listenerCount("data"),
				emitter.eventNames(),
				emitter.listeners("data").length
			];
		});

		await alike(function(events) {
			const seen = [];
			const emitter = new events.EventEmitter();

			emitter.on(events.errorMonitor, (error) => seen.push(["monitored", error.message]));

			try {
				emitter.emit("error", new Error("boom"));
			} catch (error) {
				seen.push(["thrown", error.message]);
			}

			try {
				emitter.emit("error", "a string");
			} catch (error) {
				seen.push([
					"thrown",
					error.code,
					error.message,
					error.context
				]);
			}

			try {
				emitter.on("data", 1 as never);
			} catch (error) {
				seen.push(["thrown", error.code, error.message]);
			}

			return seen;
		});

		await alike(async function(events) {
			const emitter = new events.EventEmitter();

			setTimeout(() => emitter.emit("ready", 1, 2), 1);

			const resolved = await events.once(emitter, "ready");

			setTimeout(() => emitter.emit("error", new Error("failed")), 1);

			const rejected = await events.once(emitter, "ready").catch((error: unknown) => (error as Error).message);
			const controller = new AbortController();

			setTimeout(() => {
				controller.abort();
			}, 1);

			const aborted = await events.once(emitter, "ready", { "signal": controller.signal }).catch((error: unknown) => [(error as Error).name, (error as NodeJS.ErrnoException).code]);

			return [
				resolved,
				rejected,
				aborted,
				emitter.listenerCount("ready"),
				emitter.listenerCount("error")
			];
		});

		await alike(async function(events) {
			const emitter = new events.EventEmitter();
			const seen = [];

			setTimeout(function() {
				emitter.emit("tick", 1);
				emitter.emit("tick", 2, "two");
				emitter.emit("end");
			}, 1);

			for await (const args of events.on(emitter, "tick", {
				"close": ["end"]
			})) {
				seen.push(args);
			}

			return [
				seen,
				emitter.listenerCount("tick"),
				emitter.listenerCount("end")
			];
		});

		await alike(async function(events) {
			const emitter = new events.EventEmitter({ "captureRejections": true });
			const seen = new Promise(function(resolve) {
				emitter.on("error", (error: Error) => {
					resolve(error.message);
				});
			});

			emitter.on("work", async function() {
				throw new Error("rejected");
			});
			emitter.emit("work");

			return seen;
		});

		await alike(function(events) {
			// (a class written before ES2015, calling the emitter on itself)
			function Legacy() {
				events.EventEmitter.call(this);
			}

			Object.setPrototypeOf(Legacy.prototype, events.EventEmitter.prototype);

			const legacy = new Legacy();
			let heard = 0;

			legacy.on("x", () => {
				heard += 1;
			});
			legacy.emit("x");

			return [
				heard,
				legacy instanceof events.EventEmitter,
				events.getEventListeners(legacy, "x").length,
				events.getMaxListeners(legacy)
			];
		});
	})();
}
