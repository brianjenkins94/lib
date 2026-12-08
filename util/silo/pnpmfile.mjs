// silo install's pnpm hook (install.ts): a dependency on `latest` is one on `*`. Past the week's wait, pnpm takes a
// too-young `latest` back to the newest version that's old enough, a release candidate included, where `*` takes the
// newest release, as npm's `--before` does.
export const hooks = {
	"readPackage": function(manifest) {
		for (const field of ["dependencies", "devDependencies", "optionalDependencies"]) {
			for (const [name, spec] of Object.entries(manifest[field] ?? {})) {
				if (spec === "latest") {
					manifest[field][name] = "*";
				}
			}
		}

		return manifest;
	}
};
