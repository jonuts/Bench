#!/usr/bin/env node
/* Numbers an iPhone build before it is built:

     build number  N          (CURRENT_PROJECT_VERSION)
     version       1.0.N      (MARKETING_VERSION)

   so every build has its own version and TestFlight shows "1.0.10 (10)".
   The first two parts come from VERSION_BASE below; change it there (to
   "1.1", say) and every later build follows.

   Used by the "Set the build number and the version" step in codemagic.yaml,
   from the repo root:

     node ios-app/tools/set-ios-version.mjs --version-for N
         prints 1.0.N and changes nothing.
     node ios-app/tools/set-ios-version.mjs --next LATEST [TAKEN]
         prints the number for this build. LATEST is the newest build number
         Apple has. TAKEN is the newest build number Apple has under version
         1.0.LATEST, or nothing when there is no such version yet.
     node ios-app/tools/set-ios-version.mjs N [path/to/project.pbxproj]
         sets both numbers in the project file and prints the version.

   The numbers are set in the build's own checkout and are not committed: the
   repo keeps 1.0 and 1. */

import { readFileSync, writeFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

export const VERSION_BASE = '1.0';
const PBXPROJ = 'ios-app/ios/App/App.xcodeproj/project.pbxproj';

/* A build number as a whole number, 1 or more. Anything else is an error. */
function whole(value, what = 'a build number') {
  const text = String(value ?? '').trim();
  if (!/^\d+$/.test(text) || Number(text) < 1) throw new Error(`Not ${what}: ${JSON.stringify(value ?? null)}`);
  return Number(text);
}

/* "1.0.10" for build 10. */
export function versionFor(build, base = VERSION_BASE) {
  return `${base}.${whole(build)}`;
}

/* The number for this build: one more than the newest build Apple has.

   The one exception is the first build numbered this way. Builds up to 10 went
   to TestFlight as plain "1.0", and a build that is already uploaded keeps its
   version. So while Apple has no version 1.0.LATEST yet, this build takes
   LATEST again and goes up as 1.0.LATEST: build 10 comes back as 1.0.10 (10).
   Apple lets an iPhone app use a build number again under another version. */
export function nextBuild(latest, taken) {
  const n = whole(latest, "Apple's newest build number");
  const there = String(taken ?? '').trim() !== '';
  if (there) whole(taken, `a build number for version ${versionFor(n)}`);
  return there ? n + 1 : n;
}

/* The project file's text with both numbers set, in every build configuration. */
export function stamp(pbxproj, build, base = VERSION_BASE) {
  const version = versionFor(build, base);
  const n = whole(build);
  let builds = 0, versions = 0;
  const text = pbxproj
    .replace(/CURRENT_PROJECT_VERSION = [0-9]+;/g, () => { builds++; return `CURRENT_PROJECT_VERSION = ${n};`; })
    .replace(/MARKETING_VERSION = [0-9.]+;/g, () => { versions++; return `MARKETING_VERSION = ${version};`; });
  if (!builds || !versions) throw new Error('The project file has no CURRENT_PROJECT_VERSION or no MARKETING_VERSION to set');
  return { text, version, build: n };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    const [first, second, third] = process.argv.slice(2);
    if (first === '--version-for') {
      console.log(versionFor(second));
    } else if (first === '--next') {
      console.log(nextBuild(second, third));
    } else {
      const file = second || PBXPROJ;
      const out = stamp(readFileSync(file, 'utf8'), first);
      writeFileSync(file, out.text);
      console.log(out.version);
    }
  } catch (e) {
    console.error(e.message);
    process.exit(1);
  }
}
