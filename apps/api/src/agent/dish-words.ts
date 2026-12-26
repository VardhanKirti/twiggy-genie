/**
 * The menu is in English, but people ask in Hindi and Hinglish, and models sometimes pass the dish name through as spoken.
 * This turns the food words of the dataset's dishes into the menu's spelling. Unknown words are left as they are.
 */
const WORDS: Record<string, string> = Object.fromEntries(Object.entries({
  egg: "अंडा अण्डा अंडे एग anda ande", biryani: "बिरयानी बिर्यानी biriyani briyani", chicken: "चिकन मुर्ग मुर्गा murgh murga chiken", fish: "फिश फ़िश मछली machli machhli",
  fry: "फ्राई फ्राइ फ़्राई", fried: "फ्राइड", rice: "राइस चावल chawal", paneer: "पनीर panir", dosa: "डोसा दोसा dosai", masala: "मसाला", idli: "इडली idly", sambar: "सांभर सांबर sambhar",
  vada: "वड़ा वडा बड़ा wada", pav: "पाव", bhaji: "भाजी", dal: "दाल daal", makhani: "मखनी", butter: "बटर मक्खन makkhan", mutton: "मटन gosht गोश्त", prawn: "झींगा प्रॉन jhinga", crab: "केकड़ा क्रैब kekda",
  curry: "करी", veg: "वेज", thali: "थाली", noodles: "नूडल्स noodle", paratha: "पराठा पराँठा parantha", aloo: "आलू alu", chole: "छोले chhole", bhature: "भटूरे भठूरे bhatura", pani: "पानी", puri: "पूरी पुरी poori",
  bhel: "भेल", upma: "उपमा", rava: "रवा", khichdi: "खिचड़ी khichadi", jeera: "जीरा zeera", lemon: "लेमन नींबू nimbu", gulab: "गुलाब", jamun: "जामुन", rasmalai: "रसमलाई rasmalayi",
  roll: "रोल", dabeli: "दाबेली", salad: "सलाद", tikka: "टिक्का", manchurian: "मंचूरियन", brownie: "ब्राउनी", combo: "कोंबो कॉम्बो कोम्बो कंबो", custard: "कस्टर्ड",
}).flatMap(([english, spoken]) => spoken.split(" ").map((w) => [w, english])));

export const toMenuWords = (text: string): string =>
  text.toLowerCase().split(/\s+/).map((w) => WORDS[w] ?? w).join(" ").trim();

/** "anda biryani" names a dish; it does not say the user only eats eggs and vegetables. */
export const saysEggetarian = (text: string): boolean => /eggetari|egg-?itari|एगिटेरियन|\b(eat|eats) eggs?\b|अंडा खात|anda khat/i.test(text);

/** The menu food words a sentence mentions, in any of the spellings above. */
const MENU_WORDS = new Set(Object.values(WORDS));
export const foodWords = (text: string): string[] => toMenuWords(text).split(/[^a-z]+/).filter((w) => MENU_WORDS.has(w));
