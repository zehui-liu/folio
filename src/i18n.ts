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

import { locales, type Language, type MessageVars } from "./locales";

export type { Language, MessageVars };

let currentLanguage: Language = "en";

export function resolveLanguage(value: string): Language {
  return value in locales ? (value as Language) : "en";
}

export function setLanguage(language: Language) {
  currentLanguage = language;
  document.documentElement.lang = locales[language].htmlLang;
}

/**
 * Look up a semantic message key and interpolate `{name}` placeholders.
 * Falls back to English, then to the key itself.
 */
export function tr(key: string, vars?: MessageVars) {
  const catalog = locales[currentLanguage].messages as Record<string, string>;
  const fallback = locales.en.messages as Record<string, string>;
  const template = catalog[key] ?? fallback[key] ?? key;
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (match: string, name: string) =>
    name in vars ? String(vars[name]) : match,
  );
}
