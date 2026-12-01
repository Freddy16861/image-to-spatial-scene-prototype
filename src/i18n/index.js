// UI language. English is the default; the choice is remembered per browser
// and shared by the app and the comparison page.
//
// Messages are flat `key: 'text with {vars}'` tables, one file per language.
// A value may also be a function of the vars, for things word order or number
// formatting cannot express (e.g. 1.17M vs 117 万). A key missing from a
// language falls back to English, so a partial table never shows raw keys.
//
// Static markup carries `data-i18n` / `data-i18n-title` / `data-i18n-aria`
// (plus optional `data-i18n-vars` JSON) and is re-translated in place on
// change. Dynamic text registers with onLanguageChange() and re-renders itself.
//
// Console and diagnostics output is deliberately NOT translated: it is for the
// developer, and grepping logs works better when they do not change language.

import en from './locales/en.js'
import cloudMessages from './cloudMessages.js'
import zhCN from './locales/zh-CN.js'
import ja from './locales/ja.js'
import ko from './locales/ko.js'
import es from './locales/es.js'
import fr from './locales/fr.js'
import de from './locales/de.js'
import ar from './locales/ar.js'

// `dir: 'rtl'` mirrors the page; the stylesheet uses logical properties
// (margin-inline-start, border-inline-end…) so nothing else needs to know.
export const LANGUAGES = [
  { code: 'en', name: 'English', messages: en },
  { code: 'zh-CN', name: '简体中文', messages: zhCN },
  { code: 'ja', name: '日本語', messages: ja },
  { code: 'ko', name: '한국어', messages: ko },
  { code: 'es', name: 'Español', messages: es },
  { code: 'fr', name: 'Français', messages: fr },
  { code: 'de', name: 'Deutsch', messages: de },
  { code: 'ar', name: 'العربية', messages: ar, dir: 'rtl' }
]

const DEFAULT_LANGUAGE = 'en'
const STORAGE_KEY = 'fredepth.lang'
const byCode = new Map(LANGUAGES.map((language) => [language.code, language]))
const listeners = new Set()

let current = readStored()
applyDocumentLanguage()

function applyDocumentLanguage() {
  if (typeof document === 'undefined') return
  document.documentElement.lang = current
  document.documentElement.dir = byCode.get(current).dir ?? 'ltr'
}

// localStorage can be missing (node verification scripts) or throw (private
// windows, blocked site data); either way the page still works in English.
function readStored() {
  try {
    const stored = localStorage.getItem(STORAGE_KEY)
    return byCode.has(stored) ? stored : DEFAULT_LANGUAGE
  } catch {
    return DEFAULT_LANGUAGE
  }
}

export function getLanguage() {
  return current
}

export function setLanguage(code) {
  if (code === current || !byCode.has(code)) return
  current = code
  try {
    localStorage.setItem(STORAGE_KEY, code)
  } catch {
    // Not remembered; still switches for this page.
  }
  applyDocumentLanguage()
  if (typeof document !== 'undefined') applyTranslations(document)
  for (const listener of listeners) listener(code)
}

export function onLanguageChange(listener) {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function t(key, vars = {}) {
  const cloud = import.meta.env?.VITE_DEPLOYMENT === 'cloud'
  const message = (cloud ? cloudMessages[current]?.[key] : undefined) ?? byCode.get(current).messages[key] ?? en[key]
  if (message === undefined) {
    console.warn(`[i18n] missing key: ${key}`)
    return key
  }
  if (typeof message === 'function') return message(vars)
  return message.replace(/\{(\w+)\}/g, (match, name) => (name in vars ? String(vars[name]) : match))
}

// For ids that may or may not have a translation (legacy camera paths).
export function tOr(key, fallback, vars) {
  return key in en ? t(key, vars) : fallback
}

// Dynamic UI text is passed around as either a string or a thunk; a thunk is
// re-evaluated on language change, a string stays as it was written.
export function text(value) {
  return typeof value === 'function' ? value() : (value ?? '')
}

export function applyTranslations(root) {
  for (const node of root.querySelectorAll('[data-i18n], [data-i18n-title], [data-i18n-aria]')) {
    const vars = node.dataset.i18nVars ? JSON.parse(node.dataset.i18nVars) : undefined
    if (node.dataset.i18n) node.textContent = t(node.dataset.i18n, vars)
    if (node.dataset.i18nTitle) node.title = t(node.dataset.i18nTitle, vars)
    if (node.dataset.i18nAria) node.setAttribute('aria-label', t(node.dataset.i18nAria, vars))
  }
}

export function createLanguageSelect() {
  const select = document.createElement('select')
  select.className = 'lang-select'
  select.dataset.i18nAria = 'lang.label'
  select.dataset.i18nTitle = 'lang.label'
  for (const language of LANGUAGES) select.append(new Option(language.name, language.code))
  select.value = current
  select.addEventListener('change', () => setLanguage(select.value))
  onLanguageChange((code) => {
    select.value = code
  })
  return select
}
