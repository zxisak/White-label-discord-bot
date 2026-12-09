// SPDX-License-Identifier: GPL-3.0-only
// Copyright (C) 2026 zxisak
import { isIPv4, isIPv6 } from "node:net";
import { findPhoneNumbersInText, parsePhoneNumberFromString, type NumberFound } from "libphonenumber-js/max";
import { accounts, allowedIps, phoneRegion } from "./guild.ts";

export type PiiKind = "ipv4" | "ipv6" | "phone" | "iban" | "card" | "email" | "address" | "geo";

export interface PiiMatch {
  kind: PiiKind;
  start: number;
  end: number;
  value: string;
  strong: boolean;
}

export const piiLabels: Record<PiiKind, string> = {
  ipv4: "IP address",
  ipv6: "IPv6 address",
  phone: "phone number",
  iban: "bank account number",
  card: "card number",
  email: "email address",
  address: "home address",
  geo: "GPS coordinates",
};

const minecraft = /minecraft/iu.test(accounts.platform);

// ips that are fine to post (a game server's own address, allowedIps in guild.json)
const hostAddresses = new Set(allowedIps);
const publicResolvers = new Set(["1.1.1.1", "1.0.0.1", "8.8.8.8", "8.8.4.4", "9.9.9.9", "149.112.112.112", "208.67.222.222", "208.67.220.220"]);

function ipv4Excluded(octets: number[]): boolean {
  const [a = 0, b = 0, c = 0] = octets;
  return (
    a === 0 ||
    a === 10 ||
    a === 127 ||
    a >= 224 ||
    (a === 100 && b >= 64 && b <= 127) ||
    (a === 169 && b === 254) ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168) ||
    (a === 192 && b === 0 && (c === 0 || c === 2)) ||
    (a === 198 && (b === 18 || b === 19)) ||
    (a === 198 && b === 51 && c === 100) ||
    (a === 203 && b === 0 && c === 113)
  );
}

// spaces around the dots still spell an ip ("93. 184. 216. 34"), but a list of scores looks like that too ("120. 85. 99. 140")
const ipDot = String.raw`(?:[ \t]*\.[ \t]*)`;
const ipStrict = new RegExp(
  String.raw`(?<![\w-]|\d\.|\d[ \t]+\.[ \t]*)(\d{1,3})${ipDot}(\d{1,3})${ipDot}(\d{1,3})${ipDot}(\d{1,3})(?![\w-]|\.\d|[ \t]+\.[ \t]*\d)`,
  "g",
);
// "ip93.184.216.34" or "93.184.216.34lol" still reads as an ip, but glued to letters it could be anything, so review only
const ipLoose = /(?<!\d|\d\.)(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})(?!\d|\.\d)/g;
const ipWord = /\b(?:ip|ips|adresse|address|addr)\b/u;

function findIpv4(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  const hits = [...text.matchAll(ipStrict)].map((match) => ({ match, loose: false }));
  hits.push(...[...text.matchAll(ipLoose)].map((match) => ({ match, loose: true })));
  for (const { match, loose } of hits) {
    // "093.184.216.034" still reads as an ip to people, node's check refuses the leading zeros
    const value = match.slice(1, 5).map((octet) => String(Number(octet))).join(".");
    const spaced = /[ \t]/u.test(match[0]);
    const before = text.slice(Math.max(0, match.index - 12), match.index).toLowerCase();
    // java 17.0.12.7, forge 1.2.3.4 and stuff are versions, not ips
    if (!isIPv4(value) || /\b(?:version|ver\.?|v|java|jdk|build|forge|paper)\s*$/.test(before)) {
      continue;
    }
    const octets = value.split(".").map(Number);
    if (ipv4Excluded(octets) || hostAddresses.has(value) || publicResolvers.has(value)) {
      continue;
    }
    // 1.21.4.1, toolkit 14.22.0.118 or 2.3.0.1 look like versions, so those only go to review, unless the text says it's an ip
    // (2.x is real home internet in europe, so a random looking 2.x stays sure)
    const end = match.index + match[0].length;
    const near = text.slice(Math.max(0, match.index - 30), end + 30).toLowerCase();
    // on a minecraft server a game version stays review only even next to "ip" ("whats the ip, im on 1.21.4.1")
    const mcVersion = minecraft && octets[0] === 1 && (octets[1] ?? 0) <= 21;
    const versionLike = (octets[1] ?? 0) <= 30 && (octets[2] ?? 0) <= 30;
    const version = mcVersion || (versionLike && !ipWord.test(near) && !/^:\d/u.test(text.slice(end, end + 2)));
    // file names like toolkit-1.20.1-15.2.0.27.jar would fill staff-logs with review cards
    if (loose && version) {
      continue;
    }
    // "01.23.45.12" is a timecode or a date, an ip with a leading zero only counts next to an ip word
    if (match.slice(1, 5).some((octet) => /^0\d/u.test(octet ?? "")) && !ipWord.test(near)) {
      continue;
    }
    // "120. 85. 99. 140" reads as sentences or scores, so a dot then a space needs an "ip" word near it
    if (/\d\.[ \t]/u.test(match[0]) && !ipWord.test(near)) {
      continue;
    }
    const strong = !version && !loose && (!spaced || ipWord.test(near));
    found.push({ kind: "ipv4", start: match.index, end, value: match[0], strong });
  }
  return found;
}

function findIpv6(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  for (const match of text.matchAll(/(?<![\w:])[0-9a-f]{0,4}(?::[0-9a-f]{0,4}){2,7}(?![\w:])/gi)) {
    const value = match[0];
    const groups = value.split(":").filter((group) => group !== "");
    if (!isIPv6(value) || groups.length < 3 || !/[a-f]/i.test(value) && groups.every((group) => group.length <= 2)) {
      continue;
    }
    const head = (groups[0] ?? "").toLowerCase().padStart(4, "0");
    if (/^fe[89ab]/.test(head) || /^f[cd]/.test(head) || head.startsWith("ff") || value.toLowerCase().startsWith("2001:db8")) {
      continue;
    }
    found.push({ kind: "ipv6", start: match.index, end: match.index + value.length, value, strong: true });
  }
  return found;
}

// a number without + or 00 could be an order id or a score, so it's only sure next to a word like these
const phoneWords =
  /phone|\btel\b|\btlf\b|call|\bring|text me|number|\bnum\b|\bnumer\b|numara|cell|mobile|whats ?app|signal|telegram|\bsms\b|nummer|handy|festnetz|anruf|t[ée]l[ée]phone|telef(?:on|oon)|portable|n[uú]m[ée]ro|tel[ée]fono|m[oó]vil|celular|cellulare|телефон|номер|電話|番号|携帯|电话|手机|号码|전화|번호|هاتف|رقم|جوال|फ़ोन|फोन|नंबर|nomor|telepon|điện thoại|เบอร์|โทร/iu;
const nearPhoneWord = (text: string, start: number, end: number): boolean => phoneWords.test(text.slice(Math.max(0, start - 30), end + 15));

// toll free, shared cost and premium lines are helplines and shops, nobody's personal number
const businessLines = new Set(["TOLL_FREE", "SHARED_COST", "PREMIUM_RATE", "UAN", "PAGER"]);

function findPhones(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  // the phone library is most of the cost of every message, and no number anywhere has fewer than 5 digits
  if ((text.match(/\p{Nd}/gu)?.length ?? 0) < 5) return found;
  // at: where the text the library read starts in the message
  let ips: PiiMatch[] | undefined;
  const check = (hit: NumberFound, at: number): PiiMatch | undefined => {
    const start = at + hit.startsAt;
    let end = at + hit.endsAt;
    const raw = text.slice(start, end);
    const digits = raw.replace(/\D/g, "");
    const word = nearPhoneWord(text, start, end);
    const prefixed = /^(?:\+|00|\(?0)/.test(raw.trim());
    // spain, italy, poland and others write no leading 0, so there a bare number counts next to a phone word (danish ones have 8 digits).
    // where the 0 is normal (de, gb, fr, jp) a bare one is more likely an order id. india leaves it off its mobiles tho
    // north american numbers have no leading 0 either, the pass below has its own rule for them
    const bareOk = word && digits.length >= 8 && hit.number.countryCallingCode !== "1" && (phoneRegion === "IN" || !/^\(?0/.test(hit.number.format("NATIONAL")));
    if ((prefixed ? digits.length < 9 : !bareOk) || digits.length > 15) {
      return undefined;
    }
    if (/^\d{1,2}[./-]\d{1,2}[./-]\d{2,4}$/.test(raw.trim()) || !hit.number.isValid() || businessLines.has(hit.number.getType() ?? "")) {
      return undefined;
    }
    // the library reads on into an ip right after it ("... 78 93.184.216.34"): the phone ends before it, so both get masked
    const ipHead = /^\.\d{1,3}\.\d{1,3}\.\d{1,3}(?!\d)/u.test(text.slice(end)) ? /(?<!\d)\d{1,3}$/u.exec(raw) : null;
    // only where an ip really starts: a cut with nothing after it would show the digits it cut off
    if (ipHead && (ips ??= findIpv4(text)).some((ip) => ip.start === start + ipHead.index)) {
      end = start + raw.slice(0, ipHead.index).trimEnd().length;
    }
    return { kind: "phone", start, end, value: text.slice(start, end), strong: /^(?:\+|00)/.test(raw.trim()) || word };
  };
  // phoneRegion in guild.json: how numbers written without a country code are read
  for (const hit of findPhoneNumbersInText(text, phoneRegion)) {
    const match = check(hit, 0);
    if (match) found.push(match);
  }
  // a number right after a phone ("+49 1512 3456789 10 min") makes the library read it all as one and drop it,
  // so a run with no hit is read again without up to two groups at either end
  for (const run of text.matchAll(/\+?\d[\d \t().-]{6,}\d/g)) {
    if (found.some((match) => match.start < run.index + run[0].length && match.end > run.index)) continue;
    const groups = run[0].split(/(?<=\d)(?=[ \t]+\d)/u);
    retry: for (let a = 0; a <= 2; a++) {
      for (let b = groups.length - (a === 0 ? 1 : 0); b > a && groups.length - b <= 2; b--) {
        // a list of two digit numbers (lotto, bingo) is not a phone with something glued on
        if (groups.slice(a, b).every((group) => group.replace(/\D/g, "").length <= 2)) continue;
        const part = groups.slice(a, b).join("");
        // no phone is shorter than 8 digits, the library is the slow part
        if (part.replace(/\D/g, "").length < 8) continue;
        for (const hit of findPhoneNumbersInText(part, phoneRegion)) {
          const match = check(hit, run.index + groups.slice(0, a).join("").length);
          if (match) {
            secondLook.add(match);
            found.push(match);
            break retry;
          }
        }
      }
    }
  }
  // a whatsapp chat link is the number itself
  for (const match of text.matchAll(/(?<=\bwa\.me\/)\d{8,15}(?!\d)/giu)) {
    if (parsePhoneNumberFromString(`+${match[0]}`)?.isValid()) {
      found.push({ kind: "phone", start: match.index, end: match.index + match[0].length, value: match[0], strong: true });
    }
  }
  // north american numbers have no leading 0 or +, so the DE pass never sees them.
  // plain "212 555 0111" is only a hit next to a phone word, and then only for review: game coords look exactly like that
  const regionHits = [...found];
  for (const hit of findPhoneNumbersInText(text, "CA")) {
    if (regionHits.some((other) => hit.startsAt < other.end && hit.endsAt > other.start)) {
      continue;
    }
    const raw = text.slice(hit.startsAt, hit.endsAt);
    const word = nearPhoneWord(text, hit.startsAt, hit.endsAt);
    const shaped =
      (/^(?:1[ .-]?)?\d{3}[ .-]\d{3}[ .-]\d{4}$/.test(raw) || /^(?:1[ .-]?)?\(\d{3}\)[ .-]?\d{3}[ .-]\d{4}$/.test(raw)) && /^1|[(.-]/.test(raw);
    const plain = /^(?:1 ?)?\d{3} ?\d{3} ?\d{4}$/.test(raw);
    if ((shaped || (plain && word)) && hit.number.isValid() && !businessLines.has(hit.number.getType() ?? "")) {
      found.push({ kind: "phone", start: hit.startsAt, end: hit.endsAt, value: raw, strong: shaped && word });
    }
  }
  return found;
}

const ibanLengths: Record<string, number> = {
  AT: 20, BE: 16, CH: 21, CZ: 24, DE: 22, DK: 18, ES: 24, FI: 18, FR: 27, GB: 22, HR: 21, HU: 28, IE: 22,
  IT: 27, LI: 21, LU: 20, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24,
};

function ibanValid(compact: string): boolean {
  if (ibanLengths[compact.slice(0, 2)] !== compact.length) {
    return false;
  }
  const rearranged = compact.slice(4) + compact.slice(0, 4);
  let remainder = 0;
  for (const char of rearranged) {
    const digits = /\d/.test(char) ? char : String(char.charCodeAt(0) - 55);
    for (const digit of digits) {
      remainder = (remainder * 10 + Number(digit)) % 97;
    }
  }
  return remainder === 1;
}

function findIbans(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  for (const match of text.matchAll(/(?<![A-Z0-9])[A-Z]{2}\d{2}(?: ?[A-Z0-9]{4}){2,7}(?: ?[A-Z0-9]{1,3})?(?![A-Z0-9])/gi)) {
    const compact = match[0].replace(/ /g, "").toUpperCase();
    if (ibanValid(compact)) {
      found.push({ kind: "iban", start: match.index, end: match.index + match[0].length, value: match[0], strong: true });
    }
  }
  return found;
}

function luhn(digits: string): boolean {
  let sum = 0;
  for (let index = 0; index < digits.length; index += 1) {
    let digit = Number(digits[digits.length - 1 - index]);
    if (index % 2 === 1) {
      digit *= 2;
      if (digit > 9) {
        digit -= 9;
      }
    }
    sum += digit;
  }
  return sum % 10 === 0;
}

function cardIssuer(digits: string): boolean {
  const two = Number(digits.slice(0, 2));
  const four = Number(digits.slice(0, 4));
  if (digits.length === 15) {
    return two === 34 || two === 37;
  }
  return (
    digits.startsWith("4") ||
    (two >= 51 && two <= 55) ||
    (four >= 2221 && four <= 2720) ||
    digits.startsWith("6011") ||
    digits.startsWith("65") ||
    (four >= 6440 && four <= 6499) ||
    two === 35
  );
}

function findCards(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  const pattern = /(?<![\d-])\d(?:[ -]?\d){14,15}(?!\d)/g;
  let rejectedEnd = 0;
  for (let match = pattern.exec(text); match; match = pattern.exec(text)) {
    const digits = match[0].replace(/\D/g, "");
    // a look inside a rejected match lands in any list of numbers, there only a card shaped one counts
    const retried = match.index < rejectedEnd;
    const shaped = !retried || /^\d{4}[ -]?\d{4}[ -]?\d{4}[ -]?\d{4}$|^\d{4}[ -]?\d{6}[ -]?\d{5}$/.test(match[0]);
    const before = text.slice(Math.max(0, match.index - 20), match.index).toLowerCase();
    if (shaped && (digits.length === 15 || digits.length === 16) && cardIssuer(digits) && luhn(digits) && !before.includes("seed")) {
      // grouped like the numbers before it, it could be one more list of scores: only review
      const listed = retried && text[match.index - 1] === match[0].match(/\D/u)?.[0];
      const card: PiiMatch = { kind: "card", start: match.index, end: match.index + match[0].length, value: match[0], strong: !listed };
      found.push(card);
      if (retried) {
        secondLook.add(card);
        // a card right after the rejected match must still be read from its own start
        pattern.lastIndex = Math.min(pattern.lastIndex, rejectedEnd);
      }
    } else {
      // a phone or an id right before a card ate its first group, so look again from the next digit
      pattern.lastIndex = match.index + 1;
      // only the first rejected match counts: retries moving it on would catch the next card too
      if (!retried) rejectedEnd = match.index + match[0].length;
    }
  }
  return found;
}

const ignoredMailDomains = /(?:^|\.)(?:example\.(?:com|org|net)|test|invalid|localhost)$/i;

function findEmails(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  for (const match of text.matchAll(/(?<![\w.%+-])([\w.%+-]+)@([a-z0-9-]+(?:\.[a-z0-9-]+)*\.[a-z]{2,})(?![\w-])/gi)) {
    const local = match[1] ?? "";
    const domain = match[2] ?? "";
    if (ignoredMailDomains.test(domain) || /^no-?reply$/i.test(local)) {
      continue;
    }
    found.push({ kind: "email", start: match.index, end: match.index + match[0].length, value: match[0], strong: false });
  }
  return found;
}

const streetPatterns = [
  /(?<!\p{L})\p{L}[\p{L}-]+\s?(?:straße|strasse|str\.|weg|allee|platz|gasse|damm|ufer|chaussee)\s?\d{1,4}\s?[a-z]?(?![\p{L}\d])/giu,
  /(?<![\w])\d{1,5}\s+(?:[A-Z][a-z]+\s){1,3}(?:Street|St\.?|Road|Rd\.|Avenue|Ave\.|Lane|Ln\.|Drive|Dr\.|Boulevard|Blvd\.|Court|Ct\.|Way|Close)(?!\w)/gu,
];

const postalPatterns = [
  /(?<![\d\p{L}])(?:[A-Z]-)?\d{4,5}\s+\p{Lu}[\p{L}-]+/gu,
  /(?<![A-Z0-9])[A-Z]{1,2}\d[A-Z\d]?\s?\d[A-Z]{2}(?![A-Z0-9])/g,
  /(?<!\w)[A-Z]{2}\s\d{5}(?:-\d{4})?(?!\d)/g,
  /(?<![A-Z0-9])[A-Z]\d[A-Z] ?\d[A-Z]\d(?![A-Z0-9])/g,
];

const addressReach = 40;

// only commas, "in"/"at" and a capitalized place name may sit between street and postal code, so "sells for 1000 Emeralds" isnt one
// a unit ("Apt 4", "#4") may come first
const addressGapShape = /^[,\s]*(?:(?:[Aa]pt|APT|[Uu]nit|UNIT|[Ss]uite|SUITE|#)\.?\s*\w+[,\s]+)?(?:(?:in|at)\s+)?(?:\p{Lu}[\p{L}.'-]*(?:\s+\p{Lu}[\p{L}.'-]*)*[,\s]+)?$/u;

function addressGap(gap: string): boolean {
  return gap.length <= addressReach && addressGapShape.test(gap);
}

// "4200 Blöcke", "5000 Coins": a number then a game word is a price or a distance, not a postal code
const gameWords = /^(?:bl(?:ö|oe|o)cke?n?|blocks?|coins?|diamonds?|diamanten|emeralds?|smaragde?|eisen|iron|gold|netherite|stacks?|items?|chunks?|xp|level|punkte|points|mobs?|kills?|spieler|players?|port|ticks?|tps|hp|herzen|hearts?|wins?|siege|tode|deaths?)$/iu;

function findAddresses(text: string): PiiMatch[] {
  const streets = streetPatterns.flatMap((pattern, kind) => [...text.matchAll(pattern)].map((match) => ({ match, kind })));
  const postals = postalPatterns
    .flatMap((pattern, kind) => [...text.matchAll(pattern)].map((match) => ({ match, kind })))
    .filter(({ match, kind }) => kind !== 0 || !gameWords.test(match[0].split(/\s+/u)[1] ?? ""));
  const found: PiiMatch[] = [];
  for (const { match: street, kind: streetKind } of streets) {
    const streetEnd = street.index + street[0].length;
    const hit = postals.find(
      ({ match: candidate }) =>
        (candidate.index >= streetEnd && addressGap(text.slice(streetEnd, candidate.index))) ||
        (candidate.index + candidate[0].length <= street.index && addressGap(text.slice(candidate.index + candidate[0].length, street.index))),
    );
    if (!hit) {
      continue;
    }
    const postal = hit.match;
    const start = Math.min(street.index, postal.index);
    const end = Math.max(streetEnd, postal.index + postal[0].length);
    // "Bergweg 12, 4000 Nord" happens in chat about games, so a german one is only sure with a 5 digit code (4 digit at/ch go to review).
    // uk, us and canadian codes have their own shape, that's signal enough
    const strong = hit.kind !== 0 || (streetKind === 0 && /^(?:[A-Z]-)?\d{5}\s/u.test(postal[0]));
    found.push({ kind: "address", start, end, value: text.slice(start, end), strong });
  }
  return found;
}

function findGeo(text: string): PiiMatch[] {
  const found: PiiMatch[] = [];
  for (const match of text.matchAll(/(?<![\d.])(-?\d{1,2}\.\d{4,})\s*,\s*(-?\d{1,3}\.\d{4,})(?![\d.])/g)) {
    const latitude = Number(match[1]);
    const longitude = Number(match[2]);
    if (Math.abs(latitude) <= 90 && Math.abs(longitude) <= 180) {
      found.push({ kind: "geo", start: match.index, end: match.index + match[0].length, value: match[0], strong: false });
    }
  }
  return found;
}

// hits from a second look at a run the first look rejected (phones, cards). they only fill gaps: one that pushed out a
// hit the first look found would leave that one unmasked
const secondLook = new WeakSet<PiiMatch>();

export function findPii(text: string): PiiMatch[] {
  const all = [
    ...findIbans(text),
    ...findCards(text),
    ...findIpv4(text),
    ...findIpv6(text),
    ...findPhones(text),
    ...findEmails(text),
    ...findAddresses(text),
    ...findGeo(text),
  ];
  const first = keepApart(all.filter((match) => !secondLook.has(match)));
  const gaps = all.filter((match) => secondLook.has(match) && !first.some((other) => other.start < match.end && match.start < other.end));
  return keepApart([...first, ...gaps]);
}

/** overlapping matches: the first one wins, a strong one beats a weak one */
function keepApart(matches: PiiMatch[]): PiiMatch[] {
  const all = matches.sort((a, b) => a.start - b.start || Number(b.strong) - Number(a.strong) || b.end - b.start - (a.end - a.start));
  const kept: PiiMatch[] = [];
  for (const match of all) {
    const last = kept[kept.length - 1];
    if (last && match.start < last.end) {
      if (match.strong && !last.strong) {
        kept[kept.length - 1] = match;
      }
      continue;
    }
    kept.push(match);
  }
  return kept;
}

function keepEnds(value: string, head: number, tail: number): string {
  let digitIndex = 0;
  const total = value.replace(/\D/g, "").length;
  return value.replace(/\d/g, (digit) => {
    digitIndex += 1;
    return digitIndex <= head || digitIndex > total - tail ? digit : "*";
  });
}

function maskValue(match: PiiMatch): string {
  switch (match.kind) {
    case "ipv4": {
      const parts = match.value.split(/[ \t]*\.[ \t]*/u);
      return `${parts[0]}.***.***.${parts[3]}`;
    }
    case "ipv6":
      return `${match.value.split(":")[0]}:****`;
    case "phone":
      return keepEnds(match.value, 3, 2);
    case "iban":
      return `${match.value.slice(0, 4)} **** ${match.value.slice(-2)}`;
    case "card":
      return `**** ${match.value.replace(/\D/g, "").slice(-4)}`;
    case "email": {
      const domain = match.value.split("@")[1] ?? "";
      return `${match.value[0]}***@***.${domain.split(".").pop()}`;
    }
    case "address":
      return "[address]";
    case "geo":
      return "[coordinates]";
  }
}

function replaceMatches(text: string, matches: PiiMatch[], render: (match: PiiMatch) => string): string {
  let result = "";
  let at = 0;
  for (const match of matches) {
    result += text.slice(at, match.start) + render(match);
    at = match.end;
  }
  return result + text.slice(at);
}

/** a digit of any script as 0-9: digit blocks are runs of ten, so it's how far it sits from the start of its run */
function digitValue(digit: string): string {
  let code = digit.codePointAt(0) ?? 0;
  let steps = 0;
  // no cap: two digit blocks can sit right next to each other, the % 10 keeps the count right
  while (/\p{Nd}/u.test(String.fromCodePoint(code - 1))) {
    code -= 1;
    steps += 1;
  }
  return String(steps % 10);
}

/** digits of every script (fullwidth, arabic, devanagari, thai...) as 0-9, the rest as it is */
export function asciiDigits(text: string): string {
  return text.replace(/\p{Nd}/gu, (digit) => (digit >= "0" && digit <= "9" ? digit : digitValue(digit)));
}

/** circled dingbat digits (U+2776-2793, U+24F5-24FF) have no nfkc form, so they are mapped by hand */
function dingbatValue(char: string): string {
  const code = char.codePointAt(0) ?? 0;
  if (code === 0x24ff) {
    return "0";
  }
  return String(code < 0x2776 ? code - 0x24f5 + 1 : ((code - 0x2776) % 10) + 1);
}

/** fullwidth and other-script digits, invisible chars, markdown marks and lookalike dots turned into plain ascii, so they cant hide data */
export function foldText(text: string): string {
  return (
    text
      // a right-to-left override shows its run backwards ("\u202e43.612" reads as 216.34), so the run is turned around
      .replace(/\u202e([^\u202a-\u202e\u2066-\u2069\n]*)/gu, (_, run: string) => [...run].reverse().join(""))
      .normalize("NFKC")
      .replace(/\p{Cf}/gu, "")
      // invisible letters that are not format chars: grapheme joiner, hangul fillers, blank braille
      .replace(/[\u034f\u115f\u1160\u3164\uffa0\u2800]/gu, "")
      // a mark glued to a digit hides it from the number patterns (keycaps like 9\ufe0f\u20e3 are an enclosing mark)
      .replace(/(?<=[\p{Nd}.])[\p{Mn}\p{Me}]+/gu, "")
      .replace(/[\u2776-\u2793\u24f5-\u24ff]/gu, dingbatValue)
      .replace(/[\u3002\uff61]/gu, ".")
      // middle dots and bullets between digits read as a dot too
      .replace(/(?<=\d)[\u00b7\u2022\u2219\u2027\u30fb\u22c5\u2e31\u2e33\u16eb\u0701\u0702\u2e3c\ua60e\u2981\u25e6\u2218](?=\d)/gu, ".")
      .replace(/\p{Nd}/gu, (digit) => (digit >= "0" && digit <= "9" ? digit : digitValue(digit)))
      // markdown shows 93.**184**.216.34 as a plain ip
      .replace(/[*_|`~\\]/gu, "")
      // "93 [.] 184 dot 216" and the arabic decimal mark still spell an ip (" . " is left to findIpv4, it needs an ip word)
      .replace(/(?<=\d)[ \t]*(?:\[\.\]|\(\.\)|\[dot\]|\(dot\)|dot|٫)[ \t]*(?=\d)/giu, ".")
  );
}

// every kind of line break, blank lines between them, and quote, heading, subtext or list marks after each ("93.\n> # 184")
const lineBreak = String.raw`[\r\n\u2028\u2029\u0085\v\f]`;
const glueOf = (marks: string) => {
  const lineGap = String.raw`[ \t]*(?:${lineBreak}[ \t]*(?:(?:${marks})(?:[ \t]+|(?=${lineBreak})))*)+`;
  // a dot on its own line, then a dot at either end of a break
  return [new RegExp(String.raw`(?<=\d)${lineGap}\.${lineGap}(?=\d)`, "gu"), new RegExp(String.raw`(?<=\d\.)${lineGap}(?=\d)|(?<=\d)${lineGap}(?=\.\d)`, "gu")] as const;
};
const glueLines = glueOf(">>>|>|-#|#{1,3}");
// bullets (* is gone after foldText) get their own join: only what they glued can be a list of scores
const glueBullets = glueOf(">>>|>|-#|#{1,3}|[+-]");
// numbers split over lines (phones, cards) take only quote marks: a bullet list of scores must stay a list
const quoteGap = String.raw`[ \t]*(?:${lineBreak}[ \t]*(?:(?:>>>|>)(?:[ \t]+|(?=${lineBreak})))*)+`;
const glueSpace = new RegExp(String.raw`(?<=[\d+])${quoteGap}(?=\d)`, "gu");
// an ipv6 split at a colon, a card split after a dash ("4111-1111-\n1111-1111")
const glueHex = new RegExp(String.raw`(?<=[\da-f]:|\d-)${quoteGap}(?=[\da-f])|(?<=[\da-f])${quoteGap}(?=:[\da-f])`, "giu");
// a bullet list of scores glues into an ip too, so what only the bullets glued is review without an ip word near
const listShape = (text: string, match: PiiMatch): boolean =>
  match.kind === "ipv4" && !ipWord.test(text.slice(Math.max(0, match.start - 30), match.end + 30).toLowerCase());

/** the text to show plus its matches: the folded copy only when folding finds more, so normal fancy text stays as typed */
export function scanPii(text: string): { text: string; matches: PiiMatch[] } {
  const raw = findPii(text);
  // a line break between the pieces still reads as one number in discord ("93.\n184.\n216.\n34"). only a break a dot
  // touches is glued: a list of ratings or scores one per line ("4.5\n3.8\n4.2") must not turn into an ip
  const join = (folded: string, [alone, dot]: typeof glueLines = glueLines) => folded.replace(alone, ".").replace(dot, "").replace(glueSpace, " ");
  // its own try: a dash at the end of a line glued to the next one can break a phone the plain join found
  const hex = (joined: string) => joined.replace(glueHex, "");
  // folding can break a raw hit ("93.184.216.34|9" turns into 93.184.216.349) while it shows another (a fullwidth ip),
  // so the raw hits are kept as typed and only the text around them is folded: both get masked
  const aroundHits = (fold: (part: string) => string) => {
    let out = "";
    let at = 0;
    const kept: PiiMatch[] = [];
    for (const match of raw) {
      out += fold(text.slice(at, match.start));
      kept.push({ ...match, start: out.length, end: out.length + match.end - match.start });
      out += text.slice(match.start, match.end);
      at = match.end;
    }
    return { text: out + fold(text.slice(at)), kept };
  };
  const folded = foldText(text);
  // the bullet joins come after the others: what those already found sure stays sure
  const candidates = [
    { ...aroundHits(foldText), bulleted: false },
    { ...aroundHits((part) => join(foldText(part))), bulleted: false },
    { ...aroundHits((part) => hex(join(foldText(part)))), bulleted: false },
    { ...aroundHits((part) => join(foldText(part), glueBullets)), bulleted: true },
  ];
  if (raw.length > 0) {
    const whole = [folded, join(folded), hex(join(folded))].map((candidate) => ({ text: candidate, kept: [], bulleted: false }));
    candidates.splice(3, 0, ...whole);
    candidates.push({ text: join(folded, glueBullets), kept: [], bulleted: true });
  }
  const strong = (list: PiiMatch[]) => list.filter((match) => match.strong).length;
  // an iban folding showed holds a phone shaped part the raw text finds too, the iban masks more of it
  const ibans = (list: PiiMatch[]) => list.filter((match) => match.kind === "iban").length;
  let best = { text, matches: raw };
  const seen = new Set([text]);
  const sure = new Set(raw.filter((match) => match.strong).map((match) => match.value));
  for (const candidate of candidates) {
    if (seen.has(candidate.text)) continue;
    seen.add(candidate.text);
    const hits = findPii(candidate.text).map((match) =>
      candidate.bulleted && !sure.has(match.value) && listShape(candidate.text, match) ? { ...match, strong: false } : match,
    );
    for (const match of hits) if (match.strong) sure.add(match.value);
    const found = keepApart([...candidate.kept, ...hits]);
    // more sure hits win, then more hits: a pile of decoy emails must not push out one sure ip
    const more = strong(found) - strong(best.matches) || found.length - best.matches.length || ibans(found) - ibans(best.matches);
    if (more > 0) {
      best = { text: candidate.text, matches: found };
    }
  }
  return best;
}

export function maskText(text: string, matches?: PiiMatch[]): string {
  const scan = matches ? { text, matches } : scanPii(text);
  return replaceMatches(scan.text, scan.matches, maskValue);
}
