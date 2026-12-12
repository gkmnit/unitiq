// What each customer has been doing in the client's own app, for their home screen.
// Titles are the customer's own work, so they are written in the language that customer works in.
"use strict";
const WORK = (() => {
  // per client: [heading, button] in each language
  const APP = {
    draftloom: { en: ["Your recent drafts", "New draft"], es: ["Tus borradores recientes", "Nuevo borrador"], hi: ["आपके हाल के ड्राफ़्ट", "नया ड्राफ़्ट"], ur: ["آپ کے حالیہ مسودے", "نیا مسودہ"], fr: ["Vos brouillons récents", "Nouveau brouillon"], pt: ["Seus rascunhos recentes", "Novo rascunho"], ar: ["مسوداتك الأخيرة", "مسودة جديدة"] },
    voxa: { en: ["Recent voice notes", "Record a voice note"], es: ["Notas de voz recientes", "Grabar una nota de voz"], hi: ["हाल के वॉइस नोट", "वॉइस नोट रिकॉर्ड करें"], ur: ["حالیہ وائس نوٹ", "وائس نوٹ ریکارڈ کریں"], fr: ["Notes vocales récentes", "Enregistrer une note"], pt: ["Notas de voz recentes", "Gravar uma nota de voz"], ar: ["أحدث الملاحظات الصوتية", "سجّل ملاحظة صوتية"] },
    retouchly: { en: ["Recent photo edits", "Upload photos"], es: ["Ediciones recientes", "Subir fotos"], hi: ["हाल के फ़ोटो एडिट", "फ़ोटो अपलोड करें"], ur: ["حالیہ تصویری ایڈٹ", "تصاویر اپ لوڈ کریں"], fr: ["Retouches récentes", "Importer des photos"], pt: ["Edições recentes", "Enviar fotos"], ar: ["أحدث تعديلات الصور", "ارفع الصور"] },
    dubline: { en: ["Recent dubbing jobs", "New dubbing job"], es: ["Doblajes recientes", "Nuevo doblaje"], hi: ["हाल के डबिंग काम", "नया डबिंग काम"], ur: ["حالیہ ڈبنگ کے کام", "نیا ڈبنگ کام"], fr: ["Doublages récents", "Nouveau doublage"], pt: ["Dublagens recentes", "Nova dublagem"], ar: ["أحدث أعمال الدبلجة", "دبلجة جديدة"] },
    "medical-coding": { en: ["Recently coded charts", "Send charts"], es: ["Historias codificadas recientes", "Enviar historias"], hi: ["हाल में कोड किए चार्ट", "चार्ट भेजें"], ur: ["حال میں کوڈ شدہ چارٹ", "چارٹ بھیجیں"], fr: ["Dossiers codés récemment", "Envoyer des dossiers"], pt: ["Prontuários codificados recentes", "Enviar prontuários"], ar: ["ملفات رُمّزت مؤخرًا", "أرسل الملفات"] },
    "call-audits": { en: ["Recently scored calls", "Upload calls"], es: ["Llamadas evaluadas recientes", "Subir llamadas"], hi: ["हाल में जाँची गई कॉल", "कॉल अपलोड करें"], ur: ["حال میں جانچی گئی کالیں", "کالیں اپ لوڈ کریں"], fr: ["Appels évalués récemment", "Importer des appels"], pt: ["Chamadas avaliadas recentes", "Enviar chamadas"], ar: ["مكالمات قُيّمت مؤخرًا", "ارفع المكالمات"] },
    "translation-new": { en: ["Recent translations", "New translation"], es: ["Traducciones recientes", "Nueva traducción"], hi: ["हाल के अनुवाद", "नया अनुवाद"], ur: ["حالیہ تراجم", "نیا ترجمہ"], fr: ["Traductions récentes", "Nouvelle traduction"], pt: ["Traduções recentes", "Nova tradução"], ar: ["أحدث الترجمات", "ترجمة جديدة"] },
    "clean-compute": { en: ["Recent compute jobs", "Start a job"], es: ["Trabajos de cómputo recientes", "Iniciar un trabajo"], hi: ["हाल के कंप्यूट जॉब", "जॉब शुरू करें"], ur: ["حالیہ کمپیوٹ جاب", "جاب شروع کریں"], fr: ["Calculs récents", "Lancer un calcul"], pt: ["Trabalhos recentes", "Iniciar um trabalho"], ar: ["أحدث مهام الحوسبة", "ابدأ مهمة"] },
  };
  const GENERIC = { en: ["Your recent work", "Start something new"], es: ["Tu trabajo reciente", "Empezar algo nuevo"], hi: ["आपका हाल का काम", "कुछ नया शुरू करें"], ur: ["آپ کا حالیہ کام", "کچھ نیا شروع کریں"], fr: ["Vos derniers travaux", "Commencer"], pt: ["Seu trabalho recente", "Começar algo novo"], ar: ["عملك الأخير", "ابدأ شيئًا جديدًا"] };
  // per customer: their last three pieces of work
  const BY = {
    "ana@example.com": ["Sourdough starter guide", "Holiday opening hours post", "Meet our new pastry chef"],
    "ben@example.co.uk": ["Cover letter: data analyst role", "Cover letter: operations lead", "Follow-up email after an interview"],
    "chloe@example.com": ["Taco Tuesday Instagram post", "Brunch menu launch thread", "Weekend specials caption"],
    "billing@devstudio.example": ["Payments API reference", "Webhooks quick start", "Changelog for version 2.4"],
    "emil@example.com": ["Why remote teams need rituals", "Lessons from ten years in sales", "Hiring your first manager"],
    "fatima@example.co.uk": ["Year 9 maths reports", "Parent update: exam dates", "Term summary for tutors"],
    "lucia@zapateria.example": ["Botines de cuero: descripción", "Sandalias de verano: ficha de producto", "Guía de tallas"],
    "priya@yogastudio.example": ["मार्च न्यूज़लेटर: वसंत योग रिट्रीट", "सुबह की नई क्लास का शेड्यूल", "प्राणायाम पर छोटा लेख"],
    "ahmed@newsdesk.example": ["شہ سرخی: بجٹ پر بحث", "کیپشن: کرکٹ میچ کی جھلکیاں", "خبر کا خلاصہ: موسم کا الرٹ"],
    "grace@grantwriters.example": ["Arts council grant: draft 3", "Youth literacy programme proposal", "Annual impact summary"],
    "nadia@shopcopy.example": ["Oak dining table listing", "Velvet armchair listing", "Bedroom collection page"],
    "kofi@ledgerlearn.example": ["Lesson 4: compound interest", "Quiz: budgeting basics", "Lesson 5: index funds"],
    "valentina@viaggi.example": ["Itinerario: 5 días en Andalucía", "Ruta de tapas por Madrid", "Escapada a la Costa Brava"],
    "hiroshi@haiku.example": ["Autumn issue introduction", "Poem notes: winter rain", "Reader letters roundup"],
    "olivia@weddingwords.example": ["Best man speech for Tom", "Maid of honour toast", "Father of the bride speech"],
    "meera@example.co.uk": ["Voice note to Paati", "Recipe question for Paati", "Birthday wishes for Appa"],
    "okonkwo@example.com": ["Sunday family update", "Message to Grandma in Lagos", "The kids' school news"],
    "lucia@example.it": ["Messaggio per la mamma", "Auguri a papà", "Notizie dalla scuola"],
    "arjun@example.ca": ["Daily update to Ba", "Diwali plans", "Voice note to the cousins"],
    "sofia@example.ae": ["Voice letter to friends in Beirut", "Weekend plans", "Wedding congratulations"],
    "karim@example.lb": ["رسالة إلى أمي", "أخبار العمل لأبي", "تهنئة بالعيد"],
    "camille@example.fr": ["Histoire du soir : le petit renard", "Conte : la lune et la mer", "Chanson pour Léa"],
    "mei@example.sg": ["Message to Grandpa in Toronto", "Lunar New Year greetings", "Weekly family update"],
    "shop@northwind.example": ["Blue glaze mugs, 24 photos", "Serving bowls, 18 photos", "Gift set banner"],
    "hello@atelierrosa.example": ["Summer collection, 40 looks", "Lookbook cover", "Linen dresses"],
    "team@kettleco.example": ["Homeware catalogue, page 12", "Cushion range", "Candle set photos"],
    "juniper@example.com.au": ["Botanical prints, colour fix", "Ocean series listings", "Frame mockups"],
    "beatriz@joias.example": ["Colares de prata, 30 fotos", "Brincos de pérola", "Banner da loja"],
    "rohan@spicebrand.example": ["मसाला पैकेट की फ़ोटो", "गरम मसाला बैनर", "नई रेंज की फ़ोटो"],
    "hello@lumenstudio.example": ["Catalogue automne, marque A", "Campagne jeans", "Accessoires, 60 photos"],
    "team@pixelpine.example": ["Pine bookshelf photos", "Desk listing images", "Spring sale banner"],
    "maya@example.com": ["Kyoto vlog, Spanish dub", "Lisbon food tour dub", "Channel trailer dub"],
    "ops@learnwell.example": ["Spreadsheet course, module 3", "Python basics, German", "Leadership course intro"],
    "tomas@example.com.br": ["Ranked match highlights, English", "Weekly stream recap", "Tournament intro"],
    "studio@brightpath.example": ["Ocean documentary, episode 2", "Wildlife series trailer", "Director interview"],
    "diego@cocina.example": ["Tacos al pastor, versión en inglés", "Mole poblano, versión en inglés", "Salsa verde rápida"],
    "fatima@tutors.example": ["الجبرا کا سبق: انگریزی ڈبنگ", "کیمسٹری کا تعارف", "امتحان کی تیاری کی ویڈیو"],
    "studio@andesmedia.example": ["Documental Los Andes, episodio 4", "Tráiler de la temporada", "Entrevista con un guía local"],
    "clara@example.de": ["Conference keynote dub", "Panel talk excerpt", "Product demo dub"],
    "factures@saintjean.example": ["Consultations du lundi", "Dossiers de pédiatrie", "Suivi diabète"],
    "facturacion@hospitalvida.example": ["Urgencias, turno de noche", "Traumatología: 12 historias", "Pediatría del fin de semana"],
    "billing@bayview.example": ["Monday family visits", "Flu clinic charts", "Annual check-ups"],
    "billing@alnoor.example": ["مكالمات دعم الفواتير", "شكاوى الإنترنت المنزلي", "مكالمات الاشتراكات الجديدة"],
    "accounts@sapna.example": ["बीमा बिक्री कॉल: सोमवार", "पॉलिसी नवीनीकरण कॉल", "नई टीम की कॉल जाँच"],
    "ops@northline.example": ["नेटवर्क शिकायत कॉल", "बिलिंग सहायता कॉल", "सिम एक्टिवेशन कॉल"],
    "financeiro@horizonte.example": ["O pequeno dragão, capítulo 3", "Contos da floresta", "Livro de colorir: textos"],
    "accounts@lahorelegal.example": ["کرایہ داری کا معاہدہ", "شراکت داری کا معاہدہ", "عدالتی نوٹس کا ترجمہ"],
    "admin@linguaverde.example": ["Curso de segurança no trabalho", "Módulo de vendas 2", "Glossário do curso"],
    "finance@atlasrobotics.example": ["Shelf detection model, run 14", "Pallet tracker fine-tune", "Night batch: box counter"],
    "compta@studiolumiere.example": ["Court métrage, scène 12", "Rendu final du générique", "Prévisualisation, séquence forêt"],
    "finance@orbitlabs.example": ["نموذج صور الأقمار: التدريب 7", "كشف السحب", "تصنيف المحاصيل"],
  };
  const FALLBACK = {
    draftloom: ["Blog post draft", "Product description", "Weekly newsletter"], voxa: ["Voice note to family", "Birthday message", "Weekly update"],
    retouchly: ["Product photos batch", "Banner retouch", "Catalogue images"], dubline: ["Episode dub", "Trailer dub", "Course module dub"],
    "medical-coding": ["Outpatient charts", "Follow-up visits", "Weekend charts"], "call-audits": ["Support calls batch", "Sales calls review", "New agent calls"],
    "translation-new": ["Product manual", "Website pages", "Marketing brochure"], "clean-compute": ["Training run", "Batch render", "Model fine-tune"],
  };
  function card(d, f) {
    const app = APP[d.companySlug] || {}, [heading, button] = app[f.lang] || app.en || GENERIC[f.lang] || GENERIC.en;
    const titles = BY[String(d.email || "").toLowerCase()] || FALLBACK[d.companySlug] || ["", "", ""].map((_, i) => `${d.companyName} ${i + 1}`);
    const it = d.plan.items[0], used = it ? d.qty[it.item_id] || 0 : 0;
    let rel; try { rel = new Intl.RelativeTimeFormat(f.loc, { numeric: "auto" }); } catch { rel = null; }
    const rows = titles.map((t, i) => {
      const n = it ? Math.max(1, Math.round(used * [0.18, 0.11, 0.07][i])) : 0;
      const when = rel ? rel.format(-[0, 1, 3][i], "day") : "";
      return `<div class="wk"><span class="wi">${["●", "●", "●"][i]}</span><span><b dir="auto">${esc(t)}</b><small>${it ? `${esc(f.num(n))} ${esc(n === 1 ? f.unit(it.unit) : f.units(it.unit))} · ` : ""}${esc(when)}</small></span></div>`;
    }).join("");
    return `<div class="card work"><div class="split"><h2>${esc(heading)}</h2><button class="btn s p" disabled>＋ ${esc(button)}</button></div>${rows}</div>`;
  }
  return { card };
})();
