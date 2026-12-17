// Every iPhone build is version 1.0.BUILDNUMBER: build 10 is version 1.0.10.
// ios-app/tools/set-ios-version.mjs works out the build number and sets both
// numbers, and codemagic.yaml calls it. Runs in plain Node:
//   node scripts/ios-version-test.mjs

import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { VERSION_BASE, nextBuild, stamp, versionFor } from '../ios-app/tools/set-ios-version.mjs';
import { finish, ok } from './lib/in-process.mjs';

const TOOL = 'ios-app/tools/set-ios-version.mjs';
const PBXPROJ = 'ios-app/ios/App/App.xcodeproj/project.pbxproj';
const throws = (fn) => { try { fn(); return false; } catch { return true; } };
const count = (s, re) => (s.match(re) || []).length;
const run = (...args) => execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', stdio: 'pipe' }).trim();

console.log('The version for a build');
ok(VERSION_BASE === '1.0', 'the version starts 1.0');
ok(versionFor(10) === '1.0.10' && versionFor('11') === '1.0.11' && versionFor(1) === '1.0.1', 'build 10 is version 1.0.10, build 11 is 1.0.11');
ok(versionFor(12, '1.1') === '1.1.12', 'another base gives 1.1.12');
ok([0, -3, 1.5, 'abc', '', '10a', ' ', undefined, null].every((b) => throws(() => versionFor(b))), 'a build number has to be a whole number, 1 or more');

console.log('The next build number');
// "latest" is the newest build Apple has; "taken" is the newest build Apple has
// under that build's own 1.0.N version, or nothing when that version doesn't exist.
ok(nextBuild('10', '') === 10, 'build 10 went up as plain 1.0, so the first numbered build is 10 again: version 1.0.10');
ok(nextBuild('10', '10') === 11, 'once 1.0.10 is at Apple, the next build is 11');
ok(nextBuild(11, '11') === 12 && nextBuild('37', '37') === 38, 'and so on, one up each time');
ok(nextBuild('10', undefined) === 10 && nextBuild('10', '  ') === 10, 'no answer for the version counts as not there');
ok(['', 'abc', '0', undefined, null, '1.0'].every((l) => throws(() => nextBuild(l, ''))), 'no latest build number from Apple is an error, not build 1');
ok(throws(() => nextBuild('10', 'abc')), 'a garbled answer for the version is an error too');

console.log('The project file');
const pbx = readFileSync(PBXPROJ, 'utf8');
const configs = count(pbx, /MARKETING_VERSION = [0-9.]+;/g);
ok(configs >= 2 && configs === count(pbx, /CURRENT_PROJECT_VERSION = [0-9]+;/g), 'has a version and a build number in each configuration');
const out = stamp(pbx, '10');
ok(out.version === '1.0.10' && out.build === 10, 'stamp says what it set');
ok(count(out.text, /MARKETING_VERSION = 1\.0\.10;/g) === configs && count(out.text, /MARKETING_VERSION = /g) === configs, 'every configuration gets version 1.0.10');
ok(count(out.text, /CURRENT_PROJECT_VERSION = 10;/g) === configs && count(out.text, /CURRENT_PROJECT_VERSION = /g) === configs, 'every configuration gets build 10');
const strip = (s) => s.replace(/(CURRENT_PROJECT_VERSION|MARKETING_VERSION) = [0-9.]+;/g, '$1;');
ok(strip(out.text) === strip(pbx), 'nothing else in the project file changes');
const again = stamp(out.text, 11).text;
ok(again.includes('MARKETING_VERSION = 1.0.11;') && !again.includes('1.0.10'), 'the next build moves 1.0.10 on to 1.0.11');
ok(throws(() => stamp('no numbers here', 10)), 'a file with nothing to set is an error, not a silent pass');
const plist = readFileSync('ios-app/ios/App/App/Info.plist', 'utf8');
ok(plist.includes('$(MARKETING_VERSION)') && plist.includes('$(CURRENT_PROJECT_VERSION)'), 'the app reads both numbers from the project file');

console.log('Run the way the build runs it');
const copy = join(mkdtempSync(join(tmpdir(), 'bench-version-')), 'project.pbxproj');
writeFileSync(copy, pbx);
ok(run('--version-for', '10') === '1.0.10', '--version-for 10 prints 1.0.10');
ok(run('--next', '10', '') === '10' && run('--next', '10') === '10' && run('--next', '10', '10') === '11', '--next prints 10 the first time and 11 after it');
ok(readFileSync(copy, 'utf8') === pbx, 'neither of those touches the project file');
ok(run('10', copy) === '1.0.10' && readFileSync(copy, 'utf8') === out.text, 'with a build number and a file: prints 1.0.10 and writes the file');
ok(throws(() => run('', copy)) && throws(() => run('--next', '')) && throws(() => run('--version-for', '')) && throws(() => run()), 'run with nothing to go on: fails');

console.log('codemagic.yaml');
const yaml = readFileSync('codemagic.yaml', 'utf8');
ok(yaml.includes('get-latest-testflight-build-number "$APP_ID")'), "asks Apple for the newest build's number");
ok(/LATEST_VERSION=\$\(node "\$TOOL" --version-for "\$LATEST"\)\n/.test(yaml) && yaml.includes('--pre-release-version "$LATEST_VERSION")'), "asks whether that build's 1.0.N version is there yet");
ok(/NEXT=\$\(node "\$TOOL" --next "\$LATEST" "\$TAKEN"\)/.test(yaml) && /VERSION=\$\(node "\$TOOL" "\$NEXT" /.test(yaml), 'works out the build number and sets both numbers with the tool');
ok(yaml.includes(`TOOL=${TOOL}`) && yaml.includes(PBXPROJ), 'points at the tool and the project file');
ok(!/PROJECT_BUILD_NUMBER/.test(yaml.replace(/^\s*#.*$/gm, '')) && !/sed -i/.test(yaml), 'no second place that sets the numbers');
ok(/\n\s+set -e\n\s+TOOL=/.test(yaml) && !/get-latest-testflight-build-number[^\n]*\|\|/.test(yaml), 'a failed question to Apple stops the build instead of guessing');
ok(/BUNDLE_ID: com\.honeytech\.bench\n/.test(yaml) && yaml.includes('--bundle-id-identifier "$BUNDLE_ID" --strict-match-identifier'), "looks the app up by Bench's own bundle id");

finish();
