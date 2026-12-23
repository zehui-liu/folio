/*
 * Copyright 2026 Folio contributors
 * SPDX-License-Identifier: Apache-2.0
 *
 * Licensed under the Apache License, Version 2.0 (the "License");
 * you may not use this file except in compliance with the License.
 * You may obtain a copy of the License at
 *
 *     http://www.apache.org/licenses/LICENSE-2.0
 *
 * Unless required by applicable law or agreed to in writing, software
 * distributed under the License is distributed on an "AS IS" BASIS,
 * WITHOUT WARRANTIES OR CONDITIONS OF ANY KIND, either express or implied.
 * See the License for the specific language governing permissions and
 * limitations under the License.
 */

import { cpSync, existsSync, readdirSync, rmSync, statSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const root = fileURLToPath(new URL("..", import.meta.url));
const source = join(root, "sidecar");
const destination = join(root, "sidecar-runtime");
const platformBinary =
  /[/\\]@anthropic-ai[/\\]claude-agent-sdk-(?:darwin|linux|win32)-[^/\\]+[/\\]/;
// Node only executes .js/.mjs/.cjs. Type sources, declaration files, source
// maps and docs make up ~60% of the SDK dependency tree and are dead weight
// in the shipped runtime. Keep license/copying/notice files for compliance.
const prunableFile = /\.(?:map|md|markdown|ts|mts|cts)$/i;
const licenseFile = /^(?:license|copying|notice)(?:\.[^/\\]+)?$/i;
const prunableDir = /[/\\](?:test|tests|__tests__|examples?|docs?|coverage)[/\\]/i;

if (!existsSync(join(source, "index.mjs"))) {
  throw new Error(`sidecar not found at ${source}`);
}

if (existsSync(destination)) {
  rmSync(destination, { recursive: true, force: true });
}

cpSync(source, destination, {
  recursive: true,
  dereference: false,
  filter: (path) => {
    if (platformBinary.test(`${path}/`)) return false;
    if (prunableDir.test(`${path}/`)) return false;
    if (path.endsWith(".test.mjs")) return false;
    const base = path.split(/[/\\]/).pop() ?? "";
    if (licenseFile.test(base)) return true;
    return !prunableFile.test(base);
  },
});

function directorySize(path) {
  let total = 0;
  const stack = [path];
  while (stack.length) {
    const current = stack.pop();
    let info;
    try {
      info = statSync(current);
    } catch {
      continue;
    }
    if (info.isDirectory()) {
      for (const entry of readdirSync(current)) {
        stack.push(join(current, entry));
      }
    } else {
      total += info.size;
    }
  }
  return total;
}

console.log(
  `sidecar runtime prepared: ${(directorySize(destination) / 1024 / 1024).toFixed(1)} MiB`,
);
