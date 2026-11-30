/** Tiny i18n: English + Hindi for navigation and the most-used actions. */
const HI: Record<string, string> = {
  Home: "होम", Projects: "प्रोजेक्ट्स", "My clips": "मेरी क्लिप्स", Calendar: "कैलेंडर", Board: "बोर्ड", Clients: "क्लाइंट्स",
  "Brand kits": "ब्रांड किट", Team: "टीम", Upgrade: "अपग्रेड", Account: "अकाउंट", Admin: "एडमिन", "Create new": "नया बनाएं",
  "Get clips in 1 click": "1 क्लिक में क्लिप्स पाएं", "Drop a YouTube link": "YouTube लिंक डालें", Upload: "अपलोड",
  Customize: "कस्टमाइज़", "Recent projects": "हाल के प्रोजेक्ट्स", "Export clip": "क्लिप एक्सपोर्ट करें", Share: "शेयर",
  Download: "डाउनलोड", Edit: "एडिट", Schedule: "शेड्यूल", Notifications: "सूचनाएं", "videos left": "वीडियो बाकी",
  "Turn long videos into": "लंबे वीडियो को बनाइए", "viral shorts": "वायरल शॉर्ट्स", Paste: "पेस्ट",
  "Log out": "लॉग आउट", Theme: "थीम", Language: "भाषा",
};

export function lang(): "en" | "hi" {
  try {
    return (localStorage.getItem("ck_lang") as "en" | "hi") || "en";
  } catch {
    return "en";
  }
}

export function t(s: string): string {
  return lang() === "hi" ? HI[s] ?? s : s;
}

export function setLang(l: "en" | "hi") {
  try {
    localStorage.setItem("ck_lang", l);
  } catch {
    /* ignore */
  }
  document.documentElement.lang = l;
}
