// Run by `bun pm version` through the `version` and `postversion` scripts in package.json.
const { version } = await Bun.file('package.json').json();

if (Bun.argv.includes('--retag')) {
	// `bun pm version` always tags as `v<version>`, but Obsidian release tags must match manifest.json exactly.
	await Bun.$`git tag -d v${version}`;
	await Bun.$`git tag -a ${version} -m ${version}`;
} else {
	// read minAppVersion from manifest.json and bump version to target version
	const manifest = await Bun.file('manifest.json').json();
	const { minAppVersion } = manifest;
	manifest.version = version;
	await Bun.write('manifest.json', JSON.stringify(manifest, null, '\t'));

	// update versions.json with target version and minAppVersion from manifest.json
	// but only if the target version is not already in versions.json
	const versions = await Bun.file('versions.json').json();
	if (!(version in versions)) {
		versions[version] = minAppVersion;
		await Bun.write('versions.json', JSON.stringify(versions, null, '\t'));
	}
}
