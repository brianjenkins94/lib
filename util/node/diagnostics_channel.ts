// A browser's diagnostics_channel: a channel by name, the same one each time it's asked for, as a package that reports
// through one takes one when it loads (undici does). Nothing here subscribes yet, so the rest is stubs.

export class Channel {
	public readonly name: string;

	public constructor(name: string) {
		this.name = name;
	}
}

const channels = new Map<string, Channel>();

export function channel(name: string) {
	if (!channels.has(name)) {
		channels.set(name, new Channel(name));
	}

	return channels.get(name);
}

function stub(): never {
	throw new Error("Not yet implemented.");
}

export { stub as hasSubscribers, stub as subscribe, stub as tracingChannel, stub as unsubscribe };

export default {
	"Channel": Channel,
	"channel": channel,
	"hasSubscribers": stub,
	"subscribe": stub,
	"tracingChannel": stub,
	"unsubscribe": stub
};
