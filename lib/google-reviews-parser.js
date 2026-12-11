import crypto from 'crypto'

/**
 * Shared Google Business Profile Email Parser & Verified FID -> Branch/City Resolver.
 * Used by BOTH Netlify serverless (`netlify/functions/api.js`) and local worker (`workers/src/services/reviews-service.js`).
 *
 * Eliminates fragile Google Maps RPC scraping by resolving exact branch + city deterministically
 * from the Google Business Profile `fid` (CID) embedded in every notification email.
 */

export const GOOGLE_FID_BRANCH_MAP = {
  '16893541500125054993': { city: 'BUCURESTI', restaurant_name: 'Roll Master (Bd. Iuliu Maniu 19)', branch_address: 'Bulevardul Iuliu Maniu 19, București', brand_name: 'Roll Master' },
  '11113724593609845233': { city: 'BUCURESTI', restaurant_name: 'Roll Master (Strada Halelor 17)', branch_address: 'Strada Halelor 17, București', brand_name: 'Roll Master' },
  '17177985276998777608': { city: 'BUCURESTI', restaurant_name: 'Roll Master (Auchan Titan)', branch_address: 'Bulevardul 1 Decembrie 1918 33A, București', brand_name: 'Roll Master' },
  '2061143753563067288': { city: 'BUCURESTI', restaurant_name: 'Roll Master (Str. Ceaikovski 9)', branch_address: 'Strada Ceaikovski 9, București', brand_name: 'Roll Master' },
  '820625959325582107': { city: 'BUCURESTI', restaurant_name: 'Poki Woki (București)', branch_address: 'București', brand_name: 'Poki Woki' },
  '9769693011596486989': { city: 'BALOTESTI', restaurant_name: 'Roll Master (DN1 Value Center)', branch_address: 'Calea București 2bis, Balotești', brand_name: 'Roll Master' },
  '11709509439320690273': { city: 'CLUJ-NAPOCA', restaurant_name: 'Roll Master (Str. Emil Isac 15)', branch_address: 'Strada Emil Isac 15, Cluj-Napoca', brand_name: 'Roll Master' },
  '8710053416848334195': { city: 'CLUJ-NAPOCA', restaurant_name: 'Poki Woki (Cluj-Napoca)', branch_address: 'Strada Emil Isac 15, Cluj-Napoca', brand_name: 'Poki Woki' },
  '759641223422042631': { city: 'CLUJ-NAPOCA', restaurant_name: 'Smash Me (Str. Avram Iancu 492)', branch_address: 'Strada Avram Iancu 492-500, Florești, Cluj', brand_name: 'Smash Me' },
  '5650123139099289761': { city: 'CONSTANTA', restaurant_name: 'Roll Master (Tomis 56)', branch_address: 'Bulevardul Tomis 56, Constanța', brand_name: 'Roll Master' },
  '1185431199393258019': { city: 'BRASOV', restaurant_name: 'Roll Master (Brașov)', branch_address: 'Calea București 107, Brașov', brand_name: 'Roll Master' },
  '11600966734718987496': { city: 'IASI', restaurant_name: 'Roll Master (Piața Voievozilor A9)', branch_address: 'Piața Voievozilor A9, Iași', brand_name: 'Roll Master' },
  '4003044515964959408': { city: 'TIMISOARA', restaurant_name: 'Roll Master (Timișoara)', branch_address: 'Strada Mareșal Constantin Prezan 70-72, Timișoara', brand_name: 'Roll Master' },
  '8886367137131391829': { city: 'ORADEA', restaurant_name: 'Roll Master (Oradea)', branch_address: 'Lotus Retail Park, Oradea', brand_name: 'Roll Master' },
  '5894239576460690232': { city: 'ORADEA', restaurant_name: 'Poki Woki (Oradea)', branch_address: 'Strada Nufărului 30, Oradea', brand_name: 'Poki Woki' },
  '7377397401999471019': { city: 'CRAIOVA', restaurant_name: 'Roll Master (Craiova)', branch_address: 'Calea București 80, Craiova', brand_name: 'Roll Master' },
  '15662966528345810492': { city: 'CRAIOVA', restaurant_name: 'Roll Master (Electroputere Mall)', branch_address: 'Electroputere Mall, Craiova', brand_name: 'Roll Master' },
  '6050939679381584558': { city: 'TARGU MURES', restaurant_name: 'Roll Master (Târgu Mureș)', branch_address: 'Bulevardul 1 Decembrie 1918 157, Târgu Mureș', brand_name: 'Roll Master' },
  '212348595255049596': { city: 'SUCEAVA', restaurant_name: 'Roll Master (Bd. George Enescu 38)', branch_address: 'Bulevardul George Enescu 38, Suceava', brand_name: 'Roll Master' },
  '9033147817665653321': { city: 'BACAU', restaurant_name: 'Roll Master (Strada 9 Mai 29)', branch_address: 'Strada 9 Mai 29, Bacău', brand_name: 'Roll Master' },
  '6473619937314026075': { city: 'GALATI', restaurant_name: 'Roll Master (Galați)', branch_address: 'Strada Brașov 91, Galați', brand_name: 'Roll Master' },
  '13395699959305862608': { city: 'PIATRA NEAMT', restaurant_name: 'Roll Master (Bulevardul Decebal 79)', branch_address: 'Bulevardul Decebal 79, Piatra Neamț', brand_name: 'Roll Master' },
  '1959385824746144773': { city: 'SIBIU', restaurant_name: 'Roll Master (Bd. Mihai Viteazul 1A)', branch_address: 'Bulevardul Mihai Viteazul 1A, Șelimbăr, Sibiu', brand_name: 'Roll Master' },
  '15451931845884224614': { city: 'PITESTI', restaurant_name: 'Roll Master (Str. Teilor 33)', branch_address: 'Strada Teilor 33, Pitești', brand_name: 'Roll Master' },
  '3584862099005911139': { city: 'TULCEA', restaurant_name: 'Roll Master (Strada Isaccei 57 bis)', branch_address: 'Strada Isaccei 57 bis, Tulcea', brand_name: 'Roll Master' }
}

const BAD_CITY_RX = /^(?:roll\s*master|poki[\s-]?woki|ikura|sushi\s*master|love\s*sushi|smash\s*me|crunch|google.*|)$/i

export function extractFidFromUrl(rawUrl = '') {
  const s = String(rawUrl || '')
  const decM = s.match(/[?&](?:fid|cid)=(\d{8,24})/i)
  if (decM) return decM[1]
  const hexM = s.match(/0x0:0x([0-9a-f]{8,20})/i)
  if (hexM) {
    try {
      return BigInt(`0x${hexM[1]}`).toString()
    } catch (_) {
      return null
    }
  }
  return null
}

export function buildDirectGoogleMapsReviewUrl(rawUrl = '') {
  const cleaned = String(rawUrl || '').replace(/\s+/g, '')
  if (!cleaned) return null
  if (cleaned.includes('/maps/reviews/data=')) return cleaned
  const postIdMatch = cleaned.match(/\/reviews\/([^?&]+)/)
  const fidMatch = cleaned.match(/fid=(\d+)/)
  if (postIdMatch && fidMatch) {
    try {
      const postId = postIdMatch[1]
      const hex = BigInt(fidMatch[1]).toString(16)
      const inner = Buffer.from(postId, 'base64')
        .toString('utf8')
        .replace(/^[^C]+/, '')
        .replace(/[^A-Za-z0-9+/=_=-]+$/, '')
      return `https://www.google.com/maps/reviews/data=!4m8!14m7!1m6!2m5!1s${postId}!2m1!1s0x0:0x${hex}!3m1!1s2@1:${inner}%7C%7C?hl=ro`
    } catch (_) {}
  }
  if (fidMatch) return `https://www.google.com/maps?cid=${fidMatch[1]}&hl=ro`
  return cleaned.split('&trk=')[0]
}

export function repairReviewCityAndBranch(review) {
  if (!review || typeof review !== 'object') return review
  const fid = extractFidFromUrl(review.review_url)
  const mapped = fid ? GOOGLE_FID_BRANCH_MAP[fid] : null
  const curCity = String(review.city || '').trim()
  const needsCity = !curCity || BAD_CITY_RX.test(curCity) || curCity.startsWith('ChIJ')

  if (mapped) {
    const next = { ...review }
    if (mapped.city) next.city = mapped.city
    if (!next.branch_address) next.branch_address = mapped.branch_address
    if (!next.restaurant_name || /google\s*business/i.test(next.restaurant_name)) {
      next.restaurant_name = mapped.restaurant_name
    }
    if (!next.brand_name && mapped.brand_name) next.brand_name = mapped.brand_name
    return next
  }
  if (needsCity) {
    return { ...review, city: '' }
  }
  return review
}

function parseRatingQueue(decodedText = '') {
  const wordToStar = { o: 1, un: 1, una: 1, '1': 1, doua: 2, 'două': 2, '2': 2, trei: 3, '3': 3, patru: 4, '4': 4, cinci: 5, '5': 5, one: 1, two: 2, three: 3, four: 4, five: 5 }
  const queue = []
  const rx = /(?:(\d+)\s+)?(?:recenzi[ei]|reviews?)\s+(?:de|of)\s+(cinci|patru|trei|dou[aă]|una|un|o|five|four|three|two|one|[1-5])\s*(?:stele|stea|stars?)/gi
  let m
  while ((m = rx.exec(decodedText)) !== null) {
    const count = Math.max(1, parseInt(m[1] || '1', 10) || 1)
    const starVal = wordToStar[String(m[2] || '').toLowerCase()] || 5
    for (let i = 0; i < count; i++) queue.push(starVal)
  }
  if (queue.length === 0) {
    const single = decodedText.match(/([1-5])\s*(?:din\s*5|stele|stea|stars?)/i)
    if (single) queue.push(Number(single[1]))
  }
  return queue
}

export function decodeEmailBodyText(raw = '') {
  const str = String(raw || '')
  if (!str) return ''
  // Detect pure base64 body
  const compact = str.replace(/\s+/g, '')
  if (compact.length >= 40 && /^[A-Za-z0-9+/=]+$/.test(compact.slice(0, 160)) && !str.includes('http')) {
    try {
      const dec = Buffer.from(compact, 'base64').toString('utf8')
      if (dec && (dec.includes('http') || dec.includes('recenzi') || dec.includes('review'))) return dec
    } catch (_) {}
  }
  // Decode UTF-8 Quoted-Printable (=C4=83 -> ă, =3D -> =, soft line breaks =\r\n)
  // Guard: never corrupt unencoded query params like ?fid=16... (only decode =3D, =20, =09, or UTF-8 high bytes >= 0x80)
  if (/=(?:[89A-Fa-f][0-9A-Fa-f]|3[Dd]|20|09)|\=\r?\n/.test(str)) {
    try {
      const unwrapped = str.replace(/=\r?\n/g, '')
      const bytes = []
      for (let i = 0; i < unwrapped.length; i++) {
        const hex = unwrapped.slice(i + 1, i + 3)
        const val = (unwrapped[i] === '=' && /^[0-9A-Fa-f]{2}$/.test(hex)) ? parseInt(hex, 16) : -1
        if (val >= 0x80 || val === 0x3D || val === 0x20 || val === 0x09) {
          bytes.push(val)
          i += 2
        } else {
          const code = unwrapped.charCodeAt(i)
          if (code < 128) bytes.push(code)
          else bytes.push(...Buffer.from(unwrapped[i], 'utf8'))
        }
      }
      return Buffer.from(bytes).toString('utf8')
    } catch (_) {}
  }
  return str
}

export function parseGoogleBusinessEmail({ subject = '', decodedText = '', cleanHtml = '', msgId = '', emailDateIso = new Date().toISOString() }) {
  decodedText = decodeEmailBodyText(decodedText)
  cleanHtml = decodeEmailBodyText(cleanHtml)
  if (/Adaug[aă]\s+programul\s+de\s+lucru|a\s+ap[aă]rut\s+o\s+fotografie\s+nou[aă]|photo\s+on\s+your/i.test(subject)) {
    return []
  }

  const fullText = `${subject}\n${decodedText}`
  const defaultBrand = /poki[\s-]?woki/i.test(fullText) ? 'Poki Woki'
    : /smash\s*me/i.test(fullText) ? 'Smash Me'
      : /crunch/i.test(fullText) ? 'Crunch'
        : /love\s*sushi/i.test(fullText) ? 'Love Sushi'
          : 'Roll Master'

  const avatars = [...new Set(String(cleanHtml || '').match(/https:\/\/lh3\.googleusercontent\.com\/a-?\/[^"'\s>]+/gi) || [])]
  const msgHash = crypto.createHash('sha1').update(String(msgId || `${subject}_${emailDateIso}`)).digest('hex').slice(0, 16)
  const ratingQueue = parseRatingQueue(decodedText)

  // Primary: Split by "Răspunde la recenzie" / "Reply to review" blocks
  const chunks = String(decodedText || '').split(/R[aă]spunde\s+la\s+recenzie|Reply\s+to\s+review/i)
  const results = []

  if (chunks.length > 1) {
    for (let idx = 0; idx < chunks.length - 1; idx++) {
      const seg = chunks[idx] || ''
      const nextSeg = chunks[idx + 1] || ''
      if (/\{\{ReviewAuthor\}\}|\{\{ReviewSnippet\}\}/i.test(seg)) continue

      const urlMatch = nextSeg.match(/<(https:\/\/(?:business\.google\.com|www\.google\.com\/maps)[^>]+)>/i)
        || seg.match(/<(https:\/\/(?:business\.google\.com|www\.google\.com\/maps)[^>]+)>/i)
        || nextSeg.match(/(https:\/\/(?:business\.google\.com\/n\/\d+\/reviews\/[^\s<>"')]+|www\.google\.com\/maps\/reviews\/data=[^\s<>"')]+))/i)
        || seg.match(/(https:\/\/(?:business\.google\.com\/n\/\d+\/reviews\/[^\s<>"')]+|www\.google\.com\/maps\/reviews\/data=[^\s<>"')]+))/i)
      const rawUrl = urlMatch ? urlMatch[1].replace(/\s+/g, '') : null
      const reviewUrl = buildDirectGoogleMapsReviewUrl(rawUrl)
      const fid = extractFidFromUrl(rawUrl) || extractFidFromUrl(reviewUrl)
      const branch = fid ? GOOGLE_FID_BRANCH_MAP[fid] : null

      const lines = seg
        .replace(/<https?:\/\/[^>]+>/g, '')
        .split(/\r?\n/)
        .map(l => l.trim())
        .filter(l =>
          l.length > 0 &&
          !/^Felicit[aă]ri!/i.test(l) &&
          !/^Cite[sș]te\s+recenzia/i.test(l) &&
          !/^Iat[aă]\s+o\s+recenzie/i.test(l) &&
          !/persoane\s+au\s+scris/i.test(l) &&
          !/recenzi[ei]\s+de\s+(cinci|patru|trei|dou[aă]|una|un|o|\d)/i.test(l) &&
          !/^Vezi\s+toate\s+recenziile/i.test(l) &&
          !/^Recenziile\s+pot\s+oferi/i.test(l) &&
          !/^Dac[aă]\s+r[aă]spunzi/i.test(l) &&
          !/^tale\s+contribuie/i.test(l) &&
          !/^mul[tț]ume[sș]ti\s+recenzen/i.test(l) &&
          !/^utile\.?$/i.test(l) &&
          !/^Vom\s+anun[tț]a/i.test(l) &&
          !/^Ai\s+primit\s+acest/i.test(l)
        )

      if (lines.length === 0) continue

      const customerName = lines[0].slice(0, 60)
      if (/^[\{\[]/.test(customerName)) continue
      const restLines = lines.slice(1)
      let origRo = ''
      let transEn = ''

      const origIdx = restLines.findIndex(l => /^\(Original\)/i.test(l))
      const transIdx = restLines.findIndex(l => /^\(Translated by Google\)/i.test(l))

      if (origIdx !== -1) {
        origRo = restLines.slice(origIdx).join(' ').replace(/^\(Original\)\s*/i, '').trim()
      }
      if (transIdx !== -1) {
        const endSlice = origIdx !== -1 && origIdx > transIdx ? origIdx : restLines.length
        transEn = restLines.slice(transIdx, endSlice).join(' ').replace(/^\(Translated by Google\)\s*/i, '').trim()
      }
      if (!origRo && !transEn && restLines.length > 0) {
        origRo = restLines.join(' ').trim()
      }

      const ratingVal = ratingQueue[results.length] ?? ratingQueue[0] ?? 5
      const commentRo = origRo || transEn || `Evaluare ${ratingVal}★ pe Google Business (fără comentariu text)`
      const commentEn = transEn || commentRo
      const brandName = branch?.brand_name || defaultBrand

      results.push({
        id: `rev_gmb_${results.length}_${msgHash}`,
        email_message_id: `${msgId}_${results.length}`,
        platform: 'google',
        source: 'email',
        brand_name: brandName,
        restaurant_name: branch?.restaurant_name || `${brandName} (Google Business)`,
        branch_address: branch?.branch_address || '',
        city: branch?.city || '',
        customer_name: customerName || 'Client Google',
        customer_avatar: avatars[results.length] || avatars[0] || null,
        review_photos: [],
        rating: ratingVal,
        max_rating: 5,
        comment: commentRo,
        comment_translations: { ro: commentRo, en: commentEn },
        sentiment: ratingVal <= 3 ? 'negative' : 'positive',
        review_url: reviewUrl,
        reviewed_at: emailDateIso
      })
    }
  }

  return results
}
