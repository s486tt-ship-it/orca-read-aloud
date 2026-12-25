// The panel and worker resolve the same voice without a network lookup.
const chineseVoices = [
  { value: 'zh-CN-XiaoxiaoNeural', label: '晓晓 · 女声（推荐）' },
  { value: 'zh-CN-XiaoyiNeural', label: '晓伊 · 女声' },
  { value: 'zh-CN-YunxiNeural', label: '云希 · 男声' },
  { value: 'zh-CN-YunjianNeural', label: '云健 · 男声' },
  { value: 'zh-CN-YunyangNeural', label: '云扬 · 男声' },
  { value: 'zh-CN-liaoning-XiaobeiNeural', label: '晓北 · 东北女声' },
  { value: 'zh-CN-shaanxi-XiaoniNeural', label: '晓妮 · 陕西女声' }
]

export const languages = [
  { value: 'zh-CN', label: '简体中文', voices: chineseVoices,
    preview: '你好，欢迎使用朗读。现在可以试听音色、语速和音量。' },
  { value: 'zh-TW', label: '繁體中文（台灣）', voices: ['HsiaoChen', 'YunJhe'],
    preview: '你好，歡迎使用朗讀。現在可以試聽音色、語速和音量。' },
  { value: 'zh-HK', label: '廣東話（香港）', voices: ['HiuMaan', 'WanLung'],
    preview: '你好，歡迎使用朗讀。你可以試聽下把聲、語速同音量。' },
  { value: 'en-US', label: 'English (US)', voices: ['Jenny', 'Guy'],
    preview: 'Hello! This is a preview of your reading voice, speed and volume.' },
  { value: 'en-GB', label: 'English (UK)', voices: ['Hollie', 'Oliver'],
    preview: 'Hello! This is a preview of your reading voice, speed and volume.' },
  { value: 'ja-JP', label: '日本語', voices: ['Nanami', 'Keita'],
    preview: 'こんにちは。読み上げの声、速さ、音量を確認できます。' },
  { value: 'ko-KR', label: '한국어', voices: ['SunHi', 'InJoon'],
    preview: '안녕하세요. 읽기 목소리와 속도, 음량을 확인해 보세요.' },
  { value: 'de-DE', label: 'Deutsch', voices: ['Tanja', 'Christoph'],
    preview: 'Hallo! Hier hören Sie die gewählte Stimme, Geschwindigkeit und Lautstärke.' },
  { value: 'es-ES', label: 'Español (España)', voices: ['Elvira', 'Alvaro'],
    preview: 'Hola. Así suenan la voz, la velocidad y el volumen que elegiste.' },
  { value: 'es-MX', label: 'Español (México)', voices: ['Dalia', 'Jorge'],
    preview: 'Hola. Así suenan la voz, la velocidad y el volumen que elegiste.' },
  { value: 'fr-FR', label: 'Français', voices: ['Yvette', 'Yves'],
    preview: 'Bonjour. Voici un aperçu de la voix, du débit et du volume choisis.' },
  { value: 'pt-BR', label: 'Português (Brasil)', voices: ['Francisca', 'Antonio'],
    preview: 'Olá! Confira a voz, a velocidade e o volume da leitura.' },
  { value: 'pt-PT', label: 'Português (Portugal)', voices: ['Raquel', 'Duarte'],
    preview: 'Olá! Ouça a voz, a velocidade e o volume da leitura.' },
  { value: 'ru-RU', label: 'Русский', voices: ['Svetlana', 'Dmitry'],
    preview: 'Здравствуйте! Так звучит выбранный голос с текущей скоростью и громкостью.' },
  { value: 'tr-TR', label: 'Türkçe', voices: ['Emel', 'Ahmet'],
    preview: 'Merhaba! Seçtiğiniz sesi, okuma hızını ve ses düzeyini dinleyin.' },
  { value: 'ar-SA', label: 'العربية', voices: ['Zariyah', 'Hamed'],
    preview: 'مرحبًا، هذا نموذج لصوت القراءة وسرعتها ومستوى الصوت.' },
  { value: 'bn-IN', label: 'বাংলা', voices: ['Tanishaa', 'Bashkar'],
    preview: 'নমস্কার। এখানে কণ্ঠস্বর, পড়ার গতি ও শব্দের মাত্রা শুনে নিতে পারেন।' },
  { value: 'hi-IN', label: 'हिन्दी', voices: ['Swara', 'Madhur'],
    preview: 'नमस्ते। आप यहाँ आवाज़, पढ़ने की गति और ध्वनि का स्तर जाँच सकते हैं।' },
  { value: 'id-ID', label: 'Bahasa Indonesia', voices: ['Gadis', 'Ardi'],
    preview: 'Halo! Dengarkan contoh suara, kecepatan, dan volume bacaan Anda.' },
  { value: 'it-IT', label: 'Italiano', voices: ['Isabella', 'Diego'],
    preview: 'Ciao! Ecco un esempio della voce, della velocità e del volume di lettura.' },
  { value: 'ms-MY', label: 'Bahasa Melayu', voices: ['Yasmin', 'Osman'],
    preview: 'Hai! Dengar contoh suara, kelajuan dan kelantangan bacaan anda.' },
  { value: 'nl-NL', label: 'Nederlands', voices: ['Colette', 'Maarten'],
    preview: 'Hallo! Zo klinken de gekozen stem, snelheid en het volume.' },
  { value: 'pl-PL', label: 'Polski', voices: ['Zofia', 'Marek'],
    preview: 'Dzień dobry! Tak brzmi wybrany głos przy tej prędkości i głośności.' },
  { value: 'sv-SE', label: 'Svenska', voices: ['Sofie', 'Mattias'],
    preview: 'Hej! Så här låter den valda rösten med aktuell hastighet och volym.' },
  { value: 'ta-IN', label: 'தமிழ்', voices: ['Pallavi', 'Valluvar'],
    preview: 'வணக்கம். வாசிக்கும் குரல், வேகம் மற்றும் ஒலி அளவை இங்கே சரிபார்க்கலாம்.' },
  { value: 'th-TH', label: 'ไทย', voices: ['Premwadee', 'Niwat'],
    preview: 'สวัสดีค่ะ ลองฟังเสียง ความเร็ว และระดับเสียงที่คุณเลือกไว้' },
  { value: 'uk-UA', label: 'Українська', voices: ['Polina', 'Ostap'],
    preview: 'Вітаю! Так звучить вибраний голос із поточною швидкістю та гучністю.' },
  { value: 'ur-PK', label: 'اردو', voices: ['Uzma', 'Asad'],
    preview: 'السلام علیکم۔ یہاں آپ آواز، پڑھنے کی رفتار اور آواز کی بلندی جانچ سکتے ہیں۔' },
  { value: 'vi-VN', label: 'Tiếng Việt', voices: ['HoaiMy', 'NamMinh'],
    preview: 'Xin chào! Đây là giọng đọc, tốc độ và âm lượng bạn đã chọn.' }
]

const interfaceTags = [
  'zh-CN', 'zh-TW', 'en-US', 'ja-JP', 'ko-KR', 'de-DE', 'es-ES', 'fr-FR', 'pt-BR', 'ru-RU', 'tr-TR'
]
export const interfaceLanguages = languages.filter(item => interfaceTags.includes(item.value))

export function voicesFor(language: typeof languages[number]) {
  return language.voices.map(voice => typeof voice === 'string'
    ? { value: language.value + '-' + voice + 'Neural', label: voice }
    : voice)
}
export const EDGE_VOICES = languages.flatMap(voicesFor)

// Orca ships short language tags and zh-Hant. Language packs can use regional tags.
export function resolveLanguage(tag: string, choices = languages) {
  const parts = tag.toLowerCase().replaceAll('_', '-').split('-')
  const primary = parts[0]
  const country = parts.slice(1).find(part => part.length === 2)
  const region = primary === 'zh' && country === 'mo' ? 'hk' : country
  const match = choices.find(item => item.value.toLowerCase() === primary + '-' + region)
  if (match) return match
  if (primary === 'zh' && (parts.includes('hant') || region === 'hk')) {
    return choices.find(item => item.value === 'zh-TW')!
  }
  return choices.find(item => item.value.startsWith(primary + '-')) ?? choices.find(item => item.value === 'en-US')!
}

export function speechOptions(config: { language: string; voice: string }, locale: string) {
  const language = resolveLanguage(config.language === 'auto' ? locale : config.language)
  const voices = voicesFor(language)
  const voice = voices.find(item => item.value === config.voice) ?? voices[0]
  return { language, voices, voice }
}
