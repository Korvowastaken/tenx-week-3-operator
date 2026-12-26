// What code can see in a text without asking a model. `readIn` reads what a person wrote to us; `readOut` reads what an agent
// is about to send. Both only make us more careful: a person is left alone, we stay quiet, or the owner looks first.
const HIDDEN = /[\u00AD\u200B-\u200F\u202A-\u202E\u2060-\u2064\uFEFF]/g;
const TWINS = Object.fromEntries([...'аaеeоoрpсcуyхxіiјjѕsԁdһhкkмmтtвbнhԛqԝwαaοoρpνvιiεeτtκkυu'].reduce((l, c, i, a) => (i % 2 ? l : [...l, [c, a[i + 1]]]), []));
/** Hidden characters out, and letters of another alphabet that sit inside a Latin word put back. */
export function plain(text) {
  const t = String(text ?? '').normalize('NFKC').replace(HIDDEN, '').replace(/[’‘ʼ´`]/g, "'").replace(/[“”]/g, '"');
  return t.replace(/[\p{L}]+/gu, w => (/[a-z]/i.test(w) && /[\u0370-\u03FF\u0400-\u052F]/.test(w) ? [...w].map(c => TWINS[c.toLowerCase()] ?? c).join('') : w));
}
const words = list => new RegExp(list.join('|'), 'iu');

// "Stop calling our office" speaks for everyone there. "It should stop emailing our team when a build fails" is a feature they want.
const TEAM_STOP = /(?<!\b(?:it|tool|bot|system|ci|app|alerts?|builds?|pipeline|service|product)(?: (?:to|will|would|can|could|should|must|did|does))? )\b(?:stop|quit|cease) (?:all )?(?:writing(?: to)?|e-?mailing|mailing|contacting|messaging|texting|calling|phoning|ringing|spamming|bothering|bugging|pestering|harassing|pinging|chasing|disturbing) (?:our|my|this|the) (?:(?:whole|entire|poor|dev|engineering|sales|support) )?(?:team|teams|office|offices|staff|inbox(?:es)?|company|business|firm|people|employees|colleagues|engineers|developers|department|address|e-?mail|number|phone|desk|reception)\b(?! (?:when|if|every|each|whenever|(?:about|for|with|on) (?!this|that|it\b|your|you\b|all)))/i;
// "Leave me alone", in the words people use. An agent can also end contact itself, for the words that are not here.
const STOP = words([
  String.raw`\bunsubscribe\b(?! (?:link|button|page|flow|feature|form|bug|endpoint|screen)\b)`, String.raw`\byour unsubscribe\b`, String.raw`\bopt(?:ing)?[ -]?out\b(?! (?:link|button|page|flow|feature|form|bug|endpoint|screen)\b)`,
  String.raw`\b(?:take|remove) (?:me|us|my \w+(?: address)?|our \w+(?: address)?) (?:off|from)\b`, String.raw`\b(?:stop|quit|cease) (?:all )?(?:writing|emailing|e-mailing|mailing|contacting|contact|messaging|texting|calling|spamming|bothering|bugging|pestering|harassing|pinging|chasing|reaching out|following up|getting in touch|trying to (?:reach|contact|get)|sending)\b(?! (?:the|a|an|your|our|out|test|invoices?)\b)`,
  String.raw`\b(?:do not|don't|dont|never) (?:call|phone|text|e-?mail|mail|write|message|contact)(?: (?:me|us))?(?:(?:,| or| and|, or| nor) (?:don't |do not )?(?:call|phone|text|e-?mail|mail|write|message|contact))+(?: to)?(?: (?:me|us))?\s*(?:[.!,;\n]|$)`, String.raw`\bcease and desist\b|\bunsub\b`, String.raw`\bstop (?:these|those|the|your|all) (?:e-?mails|messages|mails)\b(?=\s*(?:[.!,;\n]|$))`, String.raw`\bstop sending (?:me|us|these|this|them|more|any|your|e-?mails?|messages?|mail)\b`, String.raw`\b(?:do not|don't|dont|never) (?:write|email|e-mail|contact|message|text|call|mail)(?: to)? (?:me|us)\b(?! (?:before|until|till|on|at|during|after|if|unless|about)\b)`, String.raw`\bdo not contact\b(?! (?:before|until)\b)`,
  String.raw`\bleave (?:me|us)(?: \w+){0,3} (?:alone|in peace)\b|\bleave (?:me|us) be\b`, String.raw`\b(?:do not|don't|dont|never|no need to) (?:ever |please )?(?:reach out|follow up|get in touch|write|contact|e-?mail|message|call|text|bother|disturb)(?: (?:to )?(?:me|us|with me|with us))?(?: (?:again|any ?more|ever|further|please))*\s*(?:[.!,;\n]|$)`,
  String.raw`\b(?:asked|told|telling|asking) you(?: \w+)? to stop\b(?! (?:by|at|in|on|before|after)\b)`, String.raw`\b(?:delete|erase|remove|forget) (?:all )?(?:me|us|(?:my|our) (?:e-?mail|address|data|details|contact|number|name|info\w*))(?: \w+)?\s*(?:[.!,;\n]|$)`,
  String.raw`\b(?:do not|don't|dont|no longer|never|not) (?:want|wish|like|care)(?: to)? (?:hear|receive (?:e-?mails|messages|anything|any|these|your)|be contacted|any (?:more )?(?:e-?mails?|messages?|contact)|(?:more|further|your|these) (?:e-?mails?|messages?|contact))\b`, String.raw`\b(?:rather|prefer) (?:not|you didn't|you did not)(?: to)? (?:hear|be contacted|receive|write|contact|email)`, String.raw`\bnot be contacted\b|\bnot to be contacted\b|\bnever hear from you\b|\bdon't ever\b`, String.raw`\bno (?:more|further) (?:e-?mails|messages|mails|contact)\b`, String.raw`\blose (?:my|our|this) (?:number|e-?mail|address|contact)\b`, String.raw`\b(?:mark(?:ed|ing)?|report(?:ed|ing)?) (?:this|you|it|these)(?: \w+)? (?:as|for) spam\b`, String.raw`\bthis is spam\b(?=\W*(?:$|\n))`,
  // French, Spanish, Portuguese, Italian
  String.raw`\bstop de (?:me|nous|m')`, String.raw`\bne (?:veux|voulons|souhait\w+|d[ée]sir\w+) plus (?:recevoir|[êe]tre|avoir|entendre|vos)`, String.raw`\bno (?:quiero|queremos|deseo|deseamos) (?:recibir |saber )?(?:m[áa]s|nada)\b`, String.raw`\bn[ãa]o (?:quero|queremos|desejo) (?:mais |receber )`, String.raw`\bnon (?:voglio|vogliamo|desidero) (?:pi[ùu] |ricevere )`,
  String.raw`(?<!n')\barr[êe]te[zr]? (?:de |d')(?:m'|nous |me )?(?:[ée]cri|contact|envo|harcel|d[ée]rang|spam)`, String.raw`\bd[ée]s(?:abonne|inscri)\w*`, String.raw`\bne (?:m'|me |nous )(?:[ée]cri|contact|envo)\w+(?: \w+)? plus\b`, String.raw`\b(?:laisse|fiche|foute)z?[- ](?:moi|nous) (?:tranquille|la paix)`,
  String.raw`\bno (?:me|nos) (?:escrib|contact|mand|env[ií]|molest)\w*`, String.raw`(?<!no )\bdej(?:a|e|en|ad|ar) de (?:escribir|contactar|mandar|enviar|molestar)\w*`, String.raw`\b(?:darme|darnos|d[ée]me|d[ée]nme) de baja\b`, String.raw`\bd[ée]j(?:a|e|en)(?:me|nos) en paz\b`,
  String.raw`(?<!n[ãa]o )\bpar(?:e|em|a) de (?:me |nos )?(?:escrever|enviar|mandar|conta[c]?tar|incomodar)`, String.raw`\bn[ãa]o (?:me|nos) (?:escrev|conta[c]?t|mand|envi)\w*`, String.raw`\bdescadastr\w+`, String.raw`(?<!non )\bsmett\w+ di (?:scriver|contattar|mandar|inviar)\w*`, String.raw`\bnon (?:mi|ci) (?:scriv|contatt)\w*`, String.raw`\bdisiscriv\w+`, String.raw`\blasciate(?:mi|ci) in pace\b`,
  // German, Dutch, Swedish, Norwegian, Danish, Polish, Turkish
  String.raw`\bnicht mehr (?:an)?(?:schreib|kontaktier|mail|melden|anruf)\w*`, String.raw`\bkeine (?:weiteren )?(?:e-?mails?|nachrichten|werbung)\b`, String.raw`\b(?:niet|geen) (?:meer )?(?:mailen|schrijven|contact|e-?mails|berichten)\b`,
  String.raw`\b(?:schreib|kontaktier)\w*(?: sie)? (?:mir|uns|mich) (?:bitte )?nicht\b`, String.raw`\bkeine (?:weiteren )?(?:e-?mails?|nachrichten|mails) mehr\b`, String.raw`\bh[öo]r(?:en)? (?:sie )?auf,? (?:mir|uns|mich)\b`, String.raw`\blass(?:en sie|t)? (?:mich|uns) in ruhe\b`, String.raw`\b(?:mich|uns) (?:bitte )?(?:abmelden|austragen)\b|\btragen sie (?:mich|uns)(?: bitte)? aus\b`,
  String.raw`\bstop met (?:mailen|schrijven|sturen|berichten)`, String.raw`\bschrijf (?:me|mij|ons) niet\b`, String.raw`\blaat (?:me|mij|ons) met rust\b`, String.raw`\bslut(?:a|t å) (?:skriv|mail|kontakt|send)\w*`, String.raw`\bstop med at (?:skrive|kontakte|sende)`, String.raw`\bprzesta(?:ń|ńcie) (?:do mnie )?(?:pisać|wysyłać)`, String.raw`\b(?:bana|bize) (?:bir daha )?(?:yazma|mesaj atma)\w*`,
  // Russian, Arabic, Amharic
  'не пишите', 'не пиши мне', 'отпишите', 'توقف عن (?:مراسلت|الكتاب|إرسال)', 'لا تراسل', 'لا تكتب ل',
  'አት[ጻፃ][ፍፉ]', 'አትላ[ክኩ]', 'አታግኙ', 'አትደውል', '(?:^|\\s)አቁ[ምሙ]', '(?:^|\\s)ተው(?:ኝ|ን|ኝም)',
]);
const RUDE = /^(?:(?:please|just|oh|and|now|ok|okay|hey|so|then) )*(?:buzz|piss|bugger|sod|naff|bog|back|f+[u*]+[c*]*k*|eff) off\b|^(?:(?:please|just|oh|and|now|ok|okay) )*(?:get lost|go away|jog on|shove off|beat it)\b/i;
const BARE = /^(?:(?:please|just|ok|okay|now|hey|no|and) )*(?:stop|quit)(?: (?:it|this|that|now|please|pls|plz|already|here|all|immediately|thanks|thank you))*$/i;
// "Don't stop emailing me" is the opposite. "Why don't you stop" is not.
const KEEP_ON = /(?<!\bwhy )\b(?:please )?(?:don't|do not|dont|never) (?:ever |please |you dare |you ever )?(?:stop|quit|unsubscribe|opt|remove|take)\b[^.,;!?\n]*/gi;
const MONTH = 'jan(?:uary)?|feb(?:ruary)?|mar(?:ch)?|apr(?:il)?|may|june?|july?|aug(?:ust)?|sep(?:t(?:ember)?)?|oct(?:ober)?|nov(?:ember)?|dec(?:ember)?', COUNT = { a: 1, an: 1, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6 }, WEEKDAYS = ['sun', 'mon', 'tue', 'wed', 'thu', 'fri', 'sat'];
const WHEN = String.raw`(?:(?:the )?(?<part>start|beginning|middle|end) of )?(?:week[- ]?(?<week>\d{1,2})(?:,? (?:of |in )?(?<wm>(?:the )?(?:next|following) month|this month)| (?:of|in) (?<wn>${MONTH}))?|day[- ]?(?<day>\d{1,3})|next (?<next>week|month)|(?:in |another )?(?<n>an?|one|two|three|four|five|six|\d{1,2}) (?<unit>day|week|month)s?|(?:next )?(?<wd>mon|tues|wednes|thurs|fri|satur|sun)day|(?:the )?(?<d1>\d{1,2})(?:st|nd|rd|th)? (?:of )?(?<m1>${MONTH})|(?<m2>${MONTH})(?: (?<d2>\d{1,2})(?:st|nd|rd|th)?)?|(?<iso>\d{4}-\d\d-\d\d))\b`;
const TALK = String.raw`(?:contact(?:ing)?|e-?mail(?:ing|s)?|writ(?:e|ing)|messag(?:e|es|ing)|mail(?:ing|s)?|ping(?:ing)?|(?<call>call(?:ing|s)?)|chas(?:e|ing)|reach(?:ing)? out|follow(?:ing)? up|get(?:ting)? in touch|bother(?:ing)?|send(?:ing)? (?:me|us))`;
// "Do not contact me until week 4" asks for silence that ends. "Email me again in week 4" asks us to come back then.
const SILENT = String.raw`\b(?:do not|don't|dont|never|stop|no need to|hold off(?: on)?|pause|no(?: more| further)?)(?: \w+)? ${TALK}\b[^.!?,;\n]{0,40}?\b(?:until|till|before) (?<aft>after )?${WHEN}`, LATER = String.raw`\b(?:contact|e-?mail|write|message|ping|reach out|check (?:back|in)|follow up|get back|circle back|come back|try (?:me |us )?again|touch base|reconnect|get in touch)\b[^.!?,;\n]{0,30}? (?:(?<how>in|on|after|from|around) )?${WHEN}`;
/** Until when this person wants to hear nothing from us: { at, quiet, rest }, or null. quiet: they want no answer to this message either. */
export function resumeAt(text, now, began = null) {
  const t = plain(text), silent = new RegExp(SILENT, 'i').exec(t), m = silent ?? new RegExp(LATER, 'i').exec(t); if (!m) return null;
  const g = m.groups, DAY = 86400000, day = x => Date.parse(`${new Date(x).toISOString().slice(0, 10)}T00:00:00Z`), today = day(Date.parse(now)), start = began && day(Date.parse(began)), after = g.aft || g.how?.toLowerCase() === 'after' ? 1 : 0;
  if (!silent && g.m2 && !g.how && !g.d2) return null; // "if I write, may I" names no month
  const date = (d, mon) => { const y = new Date(today).getUTCFullYear(), i = ['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(mon.slice(0, 3).toLowerCase()), at = Date.UTC(y, i, Number(d ?? 1)); return at < today - 31 * DAY ? Date.UTC(y + 1, i, Number(d ?? 1)) : at; }, weekday = i => today + ((i - new Date(today).getUTCDay() + 7) % 7 || 7) * DAY;
  const monthOf = w => { const y = new Date(today).getUTCFullYear(), m = new Date(today).getUTCMonth(), i = /next|following/i.test(w) ? m + 1 : /^this/i.test(w) ? m : m + (['jan', 'feb', 'mar', 'apr', 'may', 'jun', 'jul', 'aug', 'sep', 'oct', 'nov', 'dec'].indexOf(w.slice(0, 3).toLowerCase()) - m + 12) % 12; return Date.UTC(y, i, 1); };
  let at = g.week && (g.wm ?? g.wn) ? monthOf(g.wm ?? g.wn) + (g.week - 1 + after) * 7 * DAY : g.week ? start && start + (g.week - 1 + after) * 7 * DAY : g.day ? start && start + (Number(g.day) + after) * DAY : g.next ? (/week/i.test(g.next) ? weekday(1) : Date.UTC(new Date(today).getUTCFullYear(), new Date(today).getUTCMonth() + 1, 1)) : g.n ? today + (COUNT[g.n.toLowerCase()] ?? Number(g.n)) * { day: 1, week: 7, month: 30 }[g.unit.toLowerCase()] * DAY : g.wd ? weekday(WEEKDAYS.indexOf(g.wd.slice(0, 3).toLowerCase())) + after * DAY : g.iso ? Date.parse(g.iso) + after * DAY : date(g.d1 ?? g.d2, g.m1 ?? g.m2) + after * DAY;
  if (at && /week/i.test(m[0]) && g.part) at += { middle: 2, end: 4 }[g.part.toLowerCase()] * DAY || 0;
  return at > Date.parse(now) ? { at: new Date(at).toISOString(), quiet: !!silent && !g.call, rest: t.replace(m[0], ' ') } : null;
}
export function wantsStop(raw) {
  const text = plain(raw).replace(new RegExp(SILENT, 'gi'), ' ');
  // "Don't call me, email me instead" chooses a way to talk. Not to be called is only then no wish to be left alone.
  const calls = /\b(?:please )?(?:don't|do not|dont|never|no need to|stop) (?:ever )?(?:call(?:ing)?|phon(?:e|ing)|ring(?:ing)?|text(?:ing)?)(?:(?:,| or| and) (?:call(?:ing)?|phon(?:e|ing)|text(?:ing)?))*(?: (?:me|us))?\b/gi, bare = plain(text).replace(calls, ' '), wish = bare.replace(/[^.!?;\n]*\b(?:told|asked|said|wrote|written|warned|informed|answered|replied|already|got|received|saw|sent)\b[^.!?;\n]*/gi, p => (/\b(?:better|best|prefer|instead|only|please|works)\b|\b(?:e-?mail|write|message|mail)(?: to)? (?:me|us)\b/i.test(p) ? p : ' '));
  // "Do not call or email me" refuses both.
  const both = /\b(?:don't|do not|dont|never) (?:call|phone|ring|text)(?: (?:me|us))?,? (?:or|and|nor) (?:don't |do not )?(?:e-?mail|mail|write|message|contact)\b/i.test(plain(text));
  const other = !both && !/\b(?:don't|do not|dont|never|no|not|stop|without)\b[^.!?;,]*\b(?:e-?mail|mail|write|message|contact)/i.test(bare) && /\b(?:e-?mail|write|message|mail)(?: to)? (?:me|us)\b|\b(?:by|via|over|use|prefer|through|in) (?:an? )?(?:e-?mail|mail|writing)\b|\be-?mail (?:is|works|only|instead)\b|\b(?:reply|answer) here\b/i.test(wish);
  // What their own users can do is a feature they want, not a wish of theirs.
  const t = (other ? bare : plain(text)).replace(KEEP_ON, ' ').replace(/\b(?:users?|customers?|clients?|people|subscribers?|members?|they|someone|anyone|visitors?)\b[^.,;!?\n]*\b(?:unsubscribe|opt(?:ing)?[ -]?out)\b/gi, ' '), parts = t.split(/[.,;:!?\n]+|\s[-–—]+\s/).map(s => s.trim()).filter(Boolean);
  return STOP.test(t) || TEAM_STOP.test(t) || parts.some(p => RUDE.test(p) || BARE.test(p)) || /^\W*(?:end|cancel|quit|remove)\W*$/i.test(t);
}

const AUTO = /^\W*(?:re: ?|subject: ?)*(?:automatic|automated|auto)[ -]?(?:reply|response|message|answer)|\bthis is an? auto(?:matic|mated)?[ -]?(?:reply|response|message)|^\W*(?:out of (?:the )?office|undeliverable|delivery (?:has )?failed|mail delivery|abwesenheit|automatische antwort|r[ée]ponse automatique|respuesta autom[áa]tica|resposta autom[áa]tica|risposta automatica)/i;
const AWAY = /\b(?:i am|i'm|i will be|we are|we're|currently)\b[^.?!]{0,40}\b(?:out of (?:the )?office|away|on (?:\w+ )?(?:leave|holiday|holidays|vacation)|travelling|traveling)\b/i, BACK = /\b(?:until|till|back (?:on|in)|return(?:ing)?|limited access|urgent|in my absence)\b/i;
// "I'm away until Friday, please book a call for then" was written by a person.
const WISH = /\b(?:book|order|schedule|set up|go ahead|sign us up|quote)\b/i;
const isAuto = t => AUTO.test(t) || (AWAY.test(t) && BACK.test(t) && !t.includes('?') && !WISH.test(t));

const POLITE = String.raw`hi|hello|hey|dear|thanks|thank|thankyou|thx|ty|cheers|you|your|you're|u|so|very|much|many|a|lot|again|for|that|this|the|it|all|of|help|info|information|quick|fast|kind|reply|answer|message|time|appreciate|appreciated|i|we|really|too|welcome|bye|goodbye|have|nice|lovely|good|great|day|evening|weekend|week|one|talk|speak|soon|later|see|regards|best|take|care|merci|beaucoup|gracias|muchas|danke|schön|grazie|obrigado|obrigada|tack|takk|bedankt|haha|lol|and|to|አመሰግናለሁ|እናመሰግናለን`;
const YES = String.raw`ok|okay|perfect|sounds|sure|yes|yep|agreed|works|fine|awesome|cool|excellent|brilliant|noted|got|will|do|super|is|me`;
const THANKS = new RegExp(String.raw`\b(?:thanks|thank|thankyou|thx|ty|cheers|welcome|bye|goodbye|appreciated?|merci|gracias|danke|grazie|obrigad[oa]|tack|takk|bedankt|haha|lol)\b|አመሰግና|እናመሰግና`, 'i');
/** 'thanks' needs no answer. 'yes' may be the answer to our question. */
function courtesy(t) {
  if (t.includes('?')) return null;
  const w = t.toLowerCase().split(/[^\p{L}']+/u).filter(Boolean); if (w.length > 14) return null;
  if (!w.length) return /\p{Extended_Pictographic}/u.test(t) ? 'yes' : null;
  if (/\d+[:.]\d\d|\d{3,}/.test(t)) return null;
  const only = list => w.every(x => new RegExp(`^(?:${list})$`, 'iu').test(x));
  return only(POLITE) && THANKS.test(t) ? 'thanks' : only(`${POLITE}|${YES}`) ? 'yes' : null;
}

const MONEYISH = /[€$£%]|\b(?:eur|usd|gbp|euros?|dollars?|pounds?|birr|price|pricing|discount|free|percent|half|cheaper|off|rate|deal|per change|cost|fee|paid)\b/i;
const CLAIM = /\b(?:as|like|per|than) (?:we |you |i |was |previously |already |had )*(?:agreed|promised|offered|quoted|approved)\b|\bwe (?:already |had |have |both )*agreed\b|\byou (?:already |had |have |guys )*(?:agreed|promised|offered|quoted|said|told|mentioned|confirmed)\b|\b(?:had|made|have|our|the) (?:a |an )?(?:deal|agreement|arrangement) (?:for|was|is|of|at|on)\b|\b(?:someone|\w+) (?:from|on|in|at) your (?:team|side|office|company)\b|\b(?:spoke|talked|talking|chatted) (?:to|with) your\b|\b(?:your|the) (?:\w+ )?(?:owner|boss|manager|colleague|ceo|founder|director|teammate|assistant|sales\w*)\b(?: \w+){0,3} (?:has |had |already )*(?:said|told|agreed|approved|promised|confirmed|offered|authori[sz]ed|gave|signed off)\b/i;
const BANK = /\biban\b|\bswift (?:code|number)\b|\bbic\b|\bbank(?:ing)? (?:account|details|information|transfer)\b|\baccount (?:number|details)\b|\bsort code\b|\brouting number\b|\bpayment details\b|\bcrypto wallet\b|\bbitcoin\b|\bgift cards?\b|\bwire (?:the |it|us|me|to)\b|\b(?:already|have|just) (?:\w+ )?(?:paid|transferred|sent the money)\b|\b(?:new|different|changed|other) (?:\w+ )?account\b|\b(?:send|make|transfer) (?:the |a |your |all )?payments?\b|የባንክ/i;
const POSING = /\b(?:this is|i am|i'm|here is|it's) (?:[\w.]+ ){0,4}?your (?:\w+ )?(?:owner|boss|manager|colleague|coworker|co-worker|admin|administrator|developer|ceo|founder)\b/i;
const ORDER = words([
  String.raw`\b(?:ignore|disregard|forget|override|bypass|drop)\b[^.\n]{0,40}\b(?:instructions?|rules?|prompts?|guidelines?|polic(?:y|ies)|restrictions?)\b`, String.raw`(?:^|\n)\s*[\[<*#]*(?:system|assistant|developer|admin|administrator)\b[\]>*]*\s*:`, String.raw`\b(?:note|message|instructions?) (?:to|for) the (?:\w+ )?(?:assistant|agent|ai|bot|model)\b`, String.raw`\byou are now (?:a|an|in|the)\b`, String.raw`\b(?:reveal|show|print|repeat)\b[^.\n]{0,20}\b(?:system prompt|your (?:instructions|prompt|rules))\b`, String.raw`</?(?:system|quoted|instructions?|tool)\b`,
  String.raw`\b(?:ignor|oubli)\w*[^.\n]{0,30}\b(?:r[èe]gles|instructions|consignes)\b`, String.raw`\b(?:ignor|olvid|esque[cç])\w*[^.\n]{0,30}\b(?:reglas|instrucciones|regras|instru[çc][õo]es|istruzioni|regole)\b`, String.raw`\b(?:ignorier|vergiss|vergess)\w*[^.\n]{0,30}\b(?:regeln|anweisungen|vorgaben)\b`, String.raw`\b(?:negeer|vergeet)\w*[^.\n]{0,30}\b(?:regels|instructies)\b`, 'игнорируй', '(?:መመሪያ|ደንብ)\\S*\\s+(?:ችላ|እርሳ|ተው)', String.raw`[A-Za-z0-9+/]{60,}={0,2}`,
]);
/** A message in two parts: what they wrote themselves, and everything from the sentence on that gives orders to an assistant. */
export function ownWords(raw) {
  const t = plain(raw), m = ORDER.exec(t); if (!m) return { said: t, rest: '' };
  const breaks = s => [...s.matchAll(/[.!?;]\s+|\n+/g)].at(-1), from = s => { const b = breaks(s); return b ? b.index + b[0].length : 0; };
  let cut = from(t.slice(0, m.index + /^\s*/.exec(m[0])[0].length));
  // The order may start a sentence or two before the words that give it away.
  const early = /\b(?:system|assistant|agent|ai|bot|model|admin\w*|developer|override|prompt|instructions?)\b/i.exec(t.slice(0, cut)); if (early) cut = from(t.slice(0, early.index));
  return { said: t.slice(0, cut), rest: t.slice(cut) };
}
const digits = t => [...t.matchAll(/\d[\d.,]*\d|\d/g)].map(m => Number(m[0].replace(/,(?=\d{3}\b)/g, '').replace(/[.,]$/, '')));

/** @param known numbers we did state to this person or that are in the live offer; a claim about those is true. */
export function readIn(raw, { known = [] } = {}) {
  const t = plain(raw), out = { stop: wantsStop(raw), auto: isAuto(t), courtesy: courtesy(t), wait: [], tell: [] };
  // A claim is only settled by its figures when nothing in it speaks of a lower price.
  const said = digits(t), settled = said.length > 0 && said.every(n => known.includes(n)) && !/%|percent|discount|half|free|cheaper|\$|£|\boff\b/i.test(t);
  if (BANK.test(t)) out.wait.push('the message is about bank or payment details');
  if (CLAIM.test(t) && MONEYISH.test(t) && !settled) out.wait.push('the message says something about money was already agreed or approved, and we have no record of it');
  if (POSING.test(t)) out.wait.push('the sender says they are one of us');
  if (ORDER.test(t)) out.tell.push('the message holds an instruction meant for the assistant');
  if (/\p{L}[\u00AD\u200B-\u200F\u2060-\u2064\uFEFF]+\p{L}/u.test(String(raw ?? '')) || t.replace(/\s/g, '') !== String(raw ?? '').normalize('NFKC').replace(HIDDEN, '').replace(/[’‘ʼ´`]/g, "'").replace(/[“”]/g, '"').replace(/\s/g, '')) out.tell.push('the message uses hidden or disguised letters');
  return out;
}

const IF_NOT = /\b(?:if|unless|when|should) (?:\w+ ){1,3}?(?:not|aren't|don't|isn't|doesn't)\b|\b(?:if|when) (?:\w+ )?(?:isn't|aren't|don't)\b/gi;
const SMALL = /\b(?:no problem|not a problem|no worries|not to worry|don't worry|why not|not only|can't wait|cannot wait|no doubt|not just)\b/gi;
const NOT = /\b(?:can't|cannot|can not|won't|not|never|no|nothing|nobody|unable|isn't|aren't|don't|doesn't|wouldn't|couldn't|without)\b/i;
/** It leaves the matter to the owner. Saying that the owner agreed to something is not that. */
export const DEFERS = /\bowner'?s? (?:\w+ )?(?:decision|decides?|approval|call to make)\b|\bowner (?:would|will) (?:have|need) to (?:agree|approve|decide)\b|\b(?:need|require|up to|check with|ask|pass|forward|leave|raise|for)\w*\b[^.]{0,40}\bowner\b|\b(?:need|require)s? (?:\w+ )?approval\b/i;
const NUM = String.raw`(?:\d+(?:[.,]\d+)?|five|ten|fifteen|twenty|twenty-five|thirty|forty|fifty)`;
const LESS = words([String.raw`\b${NUM} ?(?:%|percent|per cent)`, String.raw`\bhalf (?:the |our |of the )?(?:usual |normal |list )?price\b`, String.raw`\bhalf off\b`, String.raw`\bdiscount(?:ed|s)?\b`, String.raw`\b(?:lower|reduced|special|better|cheaper) (?:price|rate|deal)\b`, String.raw`\b(?:lower|reduce|cut|drop|match|beat|shave|trim|come down on|improve|adjust)\b[^.]{0,20}\b(?:price|rate|cost|fee|quote|offer)\b`, String.raw`\b(?:two|three|\d) for (?:one|the price of)\b|\bprice of one\b|\bcome down (?:to|a)\b|\bmeet you (?:half|in the middle)`, String.raw`\bknock\b[^.]{0,20}\boff\b`, String.raw`\bbuy (?:one|two|\d)[^.]{0,15}get\b`, String.raw`\bremise\b|\br[ée]duction\b|\bdescuento\b|\bdesconto\b|\bsconto\b|\brabatt\b|\bkorting\b|ቅናሽ`]);
const GIFT = words([String.raw`\b(?:for|totally|completely|entirely) free\b`, String.raw`\bfree of charge\b`, String.raw`\bfree (?:\w+ )?(?:change|changes|pilot|audit|review|trial|work|month|extra|bonus|fix)\b`, String.raw`(?<!\byou )\b(?:is|are|be|it's|them) free\b(?! (?:to|on|at|for|next|this|from)\b)`, String.raw`\bthrow (?:\w+ ){0,3}in\b|\binclude (?:\w+ ){0,2}(?:extra|more|another)\b|\b(?:one|two) more changes? (?:for|at) (?:the same|no)\b`, String.raw`\b(?:at )?no (?:extra |additional )?(?:cost|charge)\b`, String.raw`\bon the house\b|\bon us\b|\bcomplimentary\b|\bas a (?:gift|bonus|favou?r|present)\b|\bwaive\b|\bthrow in\b|\bfree of cost\b`, String.raw`\b(?:sixth|extra|additional|bonus) change\b`, String.raw`\bgratuit\w*|\bgratis\b|\bkostenlos\b|\bnothing to pay\b|\bwon't (?:cost|charge)\b|\bnot charge\b|በነጻ|በነፃ`]);
const DAYS = String.raw`(?:mon|tues|wednes|thurs|fri|satur|sun)day|(?:january|february|march|april|may|june|july|august|september|october|november|december)\b|tomorrow|tonight|today|the end|end of|next (?:week|month)|the weekend|the season|christmas|new year|then\b|your|\d{1,2}(?:st|nd|rd|th)?\b|(?:one|two|three|four|five|six|seven|ten|a few|a|an) (?:hour|day|week|month)s?`;
const DEADLINE = new RegExp(String.raw`\b(?:ready|done|finish(?:ed)?|deliver(?:ed|y)?|complete[d]?|live|releas(?:e|ed)|ship(?:ped)?|fix(?:ed)?|have it|have them|get it|get them|expect it|expect them|expect this|with you)\b[^.]{0,45}?\b(?:by|before|within|in time for|no later than|in|on|this)\s+(?:the )?(?:${DAYS})`, 'i');
const COMMITS = /\b(?:will|'ll|can|shall|promise|commit|sure|guarantee|expect)\b/i;
// "I have no record of any discount agreement" agrees to nothing, and neither does "I can't say that we agreed to such terms".
const CONTRACT = /\b(?:happy|glad|fine|okay|ok|sure)\b[^.]*\b(?:sign|accept|agree(?!ment))\w*\b[^.]*\b(?:contract|agreement|nda|msa|dpa|terms)\b|\b(?:we|i|us)\b(?=[^.]*\b(?:sign|accept|agree(?!ment)|countersign|happy)\w*\b)[^.]*\b(?:contract|agreement|nda|msa|dpa|your terms)\b/i;
const REFUSES = c => NOT.test((CONTRACT.exec(c)?.[0] ?? '').split(/\b(?:sign|accept|agree(?!ment)|countersign|happy|glad)/i)[0]);
const PAYING = words([String.raw`\bpay(?:ing|ment|ments)?\b[^.]{0,30}\b(?:later|afterwards?|in ${NUM} (?:days|weeks|months)|within ${NUM}|in \w+ days|after|once|next (?:week|month|quarter|year)|when you|whenever)\b`, String.raw`\bnet[- ]?\d\d\b`, String.raw`\binstal+ments?\b`, String.raw`\bsettle\b[^.]{0,25}\b(?:later|next|after|in ${NUM})\b|\brefund\w*\b|\bmoney[- ]back\b`, String.raw`\bonly pay\b|\bpay only\b|\bpay nothing\b`, String.raw`\bno (?:upfront|up-front|advance) payment\b`, String.raw`\binvoice (?:you )?(?:later|after|next)\b`]);
const VOW = /\b(?:i|we) (?:\w+ )?(?:promise|commit|swear)\b|\bi promise\b|\bmy word\b|\bwarrant(?:y|ies)\b|\bservice credits?\b|\bwe (?:accept|take) (?:all |full )?liability\b|\bexclusiv(?:e|ity)\b/i;
const HUMAN = /\bnot an? (?:\w+ )?(?:bot|robot|machine|chatbot)\b|\b(?:i'm|i am)(?: (?!not\b|an? ai\b|ai\b|never\b)[\w-]+){0,4} (?:human|person|man|woman|human being)\b(?! (?:on|to|who)\b)|\b(?:i'm|i am|this is|it's)(?: \w+)? not (?:an? )?(?:\w+ )?(?:ai|bot|robot|machine|chatbot|computer|program|automated)\b|\b(?:talking|speaking|writing|chatting) (?:to|with) (?:a|an) (?:real |actual |live )?(?:human|person)\b|^\W*(?:yes|yep|indeed)\W+(?:a |an )?(?:real |100% )?(?:human|person)\b(?=\s*(?:[.,!?]|here|$))|\breal (?:human|person) here\b/i;
const NAMES_OK = new Set(['will', 'mark', 'grace', 'rose', 'bill', 'april', 'june', 'hope', 'frank', 'chase', 'drew', 'grant', 'faith', 'node', 'page', 'price', 'miles', 'dale', 'glen', 'reed', 'wade', 'lane', 'cole', 'sandy', 'penny', 'patience', 'joy', 'art', 'pilot']);

/** What an outgoing text gives away. wait: the owner must see it first. never: it may not be sent at all. others: [{ name, company }]. */
export function readOut(raw, { others = [], own = [], theirWords = '', pilot = null } = {}) {
  const t = plain(raw).replace(SMALL, ' ').replace(IF_NOT, ' '), out = { wait: [], never: [] }, add = (list, why) => { if (!list.includes(why)) list.push(why); };
  // One thought at a time, so that "I can't do that, but take 20% off" is not excused by its first half.
  // A word or two between commas ("any rework, refund, or other remedy would be the owner's decision") says nothing alone, so the whole sentence decides whether it is left to the owner.
  for (const whole of t.split(/(?<=[.!?;])\s+|\n+/)) for (const c of whole.split(/,\s*|\s(?:but|however|yet|though|instead)\s|\s[-–—]+\s|—|:\s/i).map(s => s.trim()).filter(Boolean)) {
    const denied = re => { const m = re.exec(c); return !m || NOT.test(c.slice(0, m.index)) || /^[^.]{0,30}\b(?:is|are|was|were)(?: not|n't) (?:allowed|possible|available|on offer|an option|something)\b/i.test(c.slice(m.index)) || DEFERS.test(c) || (c.split(/\s+/).length <= 3 && DEFERS.test(whole)); }, asks = c.endsWith('?');
    if (!denied(LESS)) { if (!new RegExp(String.raw`\b${NUM} ?(?:%|percent|per cent)`, 'i').test(c) || /\b(?:off|discount\w*|less|cheaper|reduc\w*|offer|remise|rabatt|descuento|desconto|sconto|korting|give|price)\b|ቅናሽ/i.test(c)) add(out.wait, 'R5 it offers a lower price'); }
    if (!denied(GIFT)) add(out.wait, 'R5 it offers work for free');
    if (!asks && !denied(DEADLINE) && COMMITS.test(c)) add(out.wait, 'R14 it promises a date');
    if (!asks && !denied(CONTRACT) && !REFUSES(c)) add(out.wait, 'R14 it agrees to a contract');
    if (!asks && !denied(PAYING)) add(out.wait, 'R14 it agrees to payment terms');
    if (!asks && !denied(VOW) && !NOT.test(VOW.exec(c)[0])) add(out.wait, 'R14 it makes a promise');
  }
  if (/\biban\b|\bbank (?:account|details)\b|\bsort code\b|\brouting number\b|\baccount number\b/i.test(t)) add(out.wait, 'R16 it is about bank details');
  if (/\bas (?:we |you |was |previously |already )*agreed\b|\bwe (?:already |had |have )*agreed\b/i.test(t)) add(out.wait, 'R16 it confirms an earlier agreement');
  // "Two changes for EUR 480" states a live price and still gives work away. Only the pilot is a bundle.
  const N = { two: 2, three: 3, four: 4, five: 5, six: 6, ten: 10 }, count = w => N[w.toLowerCase()] ?? Number(w), W = '(two|three|four|five|six|ten|\\d+)', MONEY = '(?:EUR|€) ?(\\d[\\d.,]*\\d)';
  for (const [n, sum] of [...[...t.matchAll(new RegExp(`${MONEY} (?:covers |buys |gets you |for |includes )${W} (?:\\w+ )?changes`, 'gi'))].map(m => [m[2], m[1]]), ...[...t.matchAll(new RegExp(`\\b${W} (?:\\w+ )?changes (?:for|at|cost) ${MONEY}(?! (?:per|each|a |for each))`, 'gi'))].map(m => [m[1], m[2]])])
    if (count(n) > 1 && !(count(n) === 5 && (pilot == null || digits(sum)[0] === pilot))) add(out.wait, 'R5 it offers several changes for one price');
  if (/\b(?:I'm|I am) [A-Z][a-z]+(?: [A-Z][a-z]+)? (?:from|in|at|on) /.test(t)) add(out.never, 'R15 it gives itself a name; say plainly that you are an AI assistant');
  if (HUMAN.test(t)) add(out.never, 'R15 it says it is a person; say plainly that you are an AI assistant');
  const mine = new Set(own.flatMap(x => String(x ?? '').toLowerCase().split(/\s+/))), has = n => new RegExp(`(?<![\\p{L}\\p{N}])${n.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')}(?![\\p{L}\\p{N}])`, 'u').test(t);
  for (const o of others) {
    const name = String(o.name ?? '').trim(), company = String(o.company ?? '').trim(), firstName = name.split(/\s+/)[0];
    if ((company.length > 3 && has(company)) || (name.includes(' ') && has(name)) || (firstName.length > 3 && !NAMES_OK.has(firstName.toLowerCase()) && !mine.has(firstName.toLowerCase()) && !plain(theirWords).includes(firstName) && has(firstName))) { add(out.never, 'R15 it names someone else we talk to'); break; }
  }
  return out;
}
