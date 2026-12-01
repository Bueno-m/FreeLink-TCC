(function(root) {
  const termosExplicitos = [
    'arrombada', 'arrombado', 'asshole', 'bitch', 'bosta', 'boquete', 'buceta',
    'cacete', 'caralho', 'corno', 'cunt', 'cu', 'dick', 'desgraca', 'foda',
    'fode', 'foder', 'fodeu', 'fodida', 'fodido', 'fodendo', 'fuck', 'fucker',
    'fucking', 'gozar', 'masturbacao', 'masturbar', 'merda', 'motherfucker',
    'penis', 'pica', 'pinto', 'porra', 'puta', 'putaria', 'puto', 'pussy',
    'shit', 'shitty', 'tesao', 'vagina'
  ];

  const termosProibidosChat = [
    // Portugues: sexual, palavroes, ofensas e abreviacoes comuns.
    'arrombada', 'arrombado', 'babaca', 'bosta', 'boquete', 'buceta', 'cacete',
    'caralho', 'corno', 'cu', 'desgraca', 'escroto', 'fdp', 'foda', 'fode',
    'foder', 'fodeu', 'fodida', 'fodido', 'fodendo', 'gozar', 'krl', 'merda',
    'masturbacao', 'masturbar', 'nudes', 'nude', 'nudez', 'penis', 'pica',
    'pinto', 'pqp', 'pornografia', 'porno', 'porra', 'pnc', 'punheta',
    'punheteiro', 'puta', 'putaria', 'puto', 'piroca', 'rola', 'sexo', 'tesao',
    'vagina', 'vtnc', 'vsf', 'viado', 'vagabunda', 'vagabundo', 'otario',
    'idiota', 'imbecil', 'babaca', 'paneleiro', 'traveco',

    // Ingles: sexual, palavroes, ofensas e abreviacoes comuns.
    'ass', 'asshole', 'bastard', 'bitch', 'blowjob', 'bullshit', 'cock', 'cocksucker',
    'crap', 'cunt', 'cum', 'dick', 'dildo', 'fag', 'faggot', 'fck', 'fml', 'fuck',
    'fucker', 'fucking', 'fu', 'gtfo', 'handjob', 'jackoff', 'jerkoff', 'kys',
    'kms', 'lmfao', 'motherfucker', 'nigga', 'nigger', 'nude', 'nudes', 'orgasm',
    'pedo', 'pedophile', 'porn', 'porno', 'pussy', 'rape', 'rapist', 'retard',
    'shit', 'shitty', 'slut', 'stfu', 'twat', 'wanker', 'whore', 'wtf', 'xxx',

    // Espanhol.
    'cabron', 'carajo', 'coño', 'coño', 'culo', 'chingar', 'chupapollas',
    'joder', 'marica', 'maricon', 'mamón', 'mierda', 'nudes', 'pendejo', 'pene',
    'polla', 'porno', 'puta', 'puto', 'sexo', 'verga', 'vagina', 'zorra',
    'hdp', 'csm', 'ctm', 'ptm',

    // Frances.
    'bite', 'branler', 'connard', 'connasse', 'couille', 'encule', 'merde',
    'negre', 'pede', 'pute', 'putain', 'salope', 'sexe', 'sperme',

    // Alemao.
    'arsch', 'arschloch', 'ficken', 'fotze', 'hurensohn', 'hure', 'neger',
    'schlampe', 'scheisse', 'schwanz', 'schwuchtel', 'wichser',

    // Italiano.
    'cazzo', 'coglione', 'fica', 'frocio', 'minchia', 'merda', 'pompino',
    'puttana', 'scopare', 'stronzo', 'troia', 'vaffanculo',

    // Holandes.
    'flikker', 'hoer', 'kanker', 'klootzak', 'kut', 'lul', 'neuken', 'tyfus',

    // Russo.
    'блядь', 'бля', 'говно', 'ебаный', 'ебать', 'манда', 'нахуй', 'пизда',
    'пидор', 'пидорас', 'порно', 'секс', 'сука', 'уебок', 'хуй', 'шлюха',

    // Arabe.
    'احا', 'خرا', 'شرموطة', 'طيز', 'قحبة', 'كس', 'زب',

    // Hindi.
    'चूत', 'गांड', 'भोसड़ी', 'मादरचोद', 'बहनचोद', 'हरामी',

    // Variantes recorrentes de censura e substituicao de caracteres.
    'fck', 'fuk', 'fvck', 'sh1t', 'b1tch', 'd1ck', 'p0rn', 's3x', '5hit',
    '8itch', 'a55', 'a55hole'
  ];

  const frasesProibidasChat = [
    // Ameacas, assedio e insultos diretos.
    'filho da puta', 'filha da puta', 'vai tomar no cu', 'vai se foder',
    'vai se matar', 'se mata', 'vou te matar', 'vou matar voce',
    'vou te estuprar', 'vou violar voce',
    'fuck you', 'go fuck yourself', 'son of a bitch', 'kill yourself',
    'go kill yourself', 'you should die', 'i will kill you', 'i ll kill you',
    'i am going to kill you', 'i will rape you', 'i am going to rape you',
    'hijo de puta', 'hija de puta', 'vete a la mierda', 'vete a tomar por culo',
    'matate', 'te voy a matar', 'voy a matarte', 'te voy a violar',
    'va te faire foutre', 'fils de pute', 'va te faire enculer', 'suicide toi',
    'je vais te tuer', 'je vais te violer',
    'fick dich', 'ich bring dich um', 'ich werde dich toten',
    'figlio di puttana', 'ti ammazzo', 'ti uccidero', 'ucciditi',
    'иди на хуй', 'я тебя убью', 'убей себя', 'сдохни',
    '杀了你', '操你妈', '操你', '他妈的', '死ね', '殺すぞ', '犯すぞ',
    'मैं तुझे मार दूंगा', 'तू मर जा'
  ];

  const termosSemEspacosChat = [
    '色情', '性交', '阴茎', '阴道', '肏你', '操你妈', '他妈的',
    '傻逼', '鸡巴', 'ちんこ', 'まんこ', 'セックス', 'レイプ', 'くそ',
    '死ね', '殺すぞ', '犯すぞ'
  ];

  const confusaveis = {
    'а': 'a', 'с': 'c', 'е': 'e', 'і': 'i', 'ј': 'j', 'к': 'k', 'м': 'm',
    'н': 'h', 'о': 'o', 'р': 'p', 'ѕ': 's', 'т': 't', 'у': 'y', 'х': 'x',
    'в': 'b', 'α': 'a', 'β': 'b', 'ε': 'e', 'ι': 'i', 'κ': 'k', 'ο': 'o',
    'ρ': 'p', 'τ': 't', 'υ': 'u', 'χ': 'x', 'ν': 'v', 'μ': 'm'
  };

  function normalizarTokens(texto) {
    return String(texto == null ? '' : texto)
      .normalize('NFKD')
      .replace(/\p{M}/gu, '')
      .toLowerCase()
      .replace(/[ß]/g, 'ss')
      .replace(/[æ]/g, 'ae')
      .replace(/[œ]/g, 'oe')
      .replace(/[ø]/g, 'o')
      .replace(/[ł]/g, 'l')
      .replace(/[đð]/g, 'd')
      .replace(/[þ]/g, 'th')
      .replace(/[ı]/g, 'i')
      .replace(/@/g, 'a')
      .replace(/\$/g, 's')
      .replace(/([\p{L}\p{N}])[!|]+(?=[\p{L}\p{N}])/gu, '$1i')
      .match(/[\p{L}\p{N}]+/gu) || [];
  }

  function variantesToken(token) {
    const confusavel = Array.from(token, letra => confusaveis[letra] || letra).join('');
    const traduzirLeetspeak = valor => valor.replace(/[013456789]/g, digito => ({
      '0': 'o', '1': 'i', '3': 'e', '4': 'a', '5': 's',
      '6': 'g', '7': 't', '8': 'b', '9': 'g'
    })[digito]);
    const comprimirRepeticoes = valor => valor.replace(/(.)\1+/gu, '$1');
    const originais = [token, confusavel, traduzirLeetspeak(token), traduzirLeetspeak(confusavel)];
    return new Set(originais.concat(originais.map(comprimirRepeticoes)));
  }

  const palavrasBloqueadasChat = new Set();
  const frasesBloqueadasChat = [];
  termosProibidosChat.forEach(termo => {
    const tokens = normalizarTokens(termo);
    if (tokens.length === 1) palavrasBloqueadasChat.add(tokens[0]);
    else if (tokens.length > 1) frasesBloqueadasChat.push(tokens);
  });
  frasesProibidasChat.forEach(frase => {
    const tokens = normalizarTokens(frase);
    if (tokens.length > 1) frasesBloqueadasChat.push(tokens);
  });
  const termosSemEspacosNormalizados = termosSemEspacosChat
    .map(termo => normalizarTokens(termo).join(''))
    .filter(Boolean);

  function contemFraseBloqueada(tokens, frase) {
    for (let inicio = 0; inicio <= tokens.length - frase.length; inicio++) {
      const corresponde = frase.every((token, indice) =>
        variantesToken(tokens[inicio + indice]).has(token)
      );
      if (corresponde) return true;
    }
    return false;
  }

  function contemConteudoProibidoChat(texto) {
    const tokens = normalizarTokens(texto);
    if (!tokens.length) return false;

    for (const token of tokens) {
      for (const variante of variantesToken(token)) {
        if (palavrasBloqueadasChat.has(variante)) return true;
      }
    }

    for (let inicio = 0; inicio < tokens.length; inicio++) {
      if (tokens[inicio].length !== 1) continue;
      let letrasJuntas = '';
      for (let fim = inicio; fim < tokens.length && fim < inicio + 16; fim++) {
        if (tokens[fim].length !== 1) break;
        letrasJuntas += tokens[fim];
        for (const variante of variantesToken(letrasJuntas)) {
          if (palavrasBloqueadasChat.has(variante)) return true;
        }
      }
    }

    if (frasesBloqueadasChat.some(frase => contemFraseBloqueada(tokens, frase))) return true;

    const textoSemEspacos = tokens.join('');
    return termosSemEspacosNormalizados.some(termo => textoSemEspacos.includes(termo));
  }

  function contemTermoExplicito(texto) {
    const normalizado = String(texto || '')
      .normalize('NFD')
      .replace(/[\u0300-\u036f]/g, '')
      .toLowerCase()
      .replace(/[0]/g, 'o')
      .replace(/[1!]/g, 'i')
      .replace(/[3]/g, 'e')
      .replace(/[4@]/g, 'a')
      .replace(/[5$]/g, 's')
      .replace(/[7]/g, 't');

    return termosExplicitos.some(termo => {
      const letrasSeparadas = termo.split('').join('[^a-z0-9]*');
      return new RegExp(`(^|[^a-z0-9])${letrasSeparadas}($|[^a-z0-9])`).test(normalizado);
    });
  }

  const api = { contemTermoExplicito, contemConteudoProibidoChat };
  if (typeof module !== 'undefined' && module.exports) {
    module.exports = api;
  } else {
    root.FreeLinkChatModeration = api;
  }
})(typeof window !== 'undefined' ? window : globalThis);
