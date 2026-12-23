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

import { zhCN, type MessageKey } from "./zh-CN";
import { en } from "./en";

export type MessageVars = Record<string, string | number>;
export type MessageCatalog = Record<MessageKey, string>;

export const locales = {
  zh: {
    label: "中文",
    htmlLang: "zh-CN",
    messages: zhCN,
  },
  en: {
    label: "English",
    htmlLang: "en",
    messages: en,
  },
} as const satisfies Record<
  string,
  { label: string; htmlLang: string; messages: MessageCatalog }
>;

export type Language = keyof typeof locales;

/**
 * To add German or French:
 *   1. Create `de.ts` / `fr.ts` with the same keys as `en.ts`.
 *   2. Import it here and add one entry to `locales`.
 * The language picker and runtime switching update automatically.
 */
