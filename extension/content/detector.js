/* global globalThis */
(() => {
  "use strict";

  const OPTION_SELECTORS = [
    '[data-testid^="option-trigger-"]',
    'button[data-cy^="option-"]',
    '[data-cy^="option-"]',
    'button[role="option"]',
    '[role="option"]',
    ".option.is-selectable",
    ".option.is-mcq",
  ];

  const SPECIFIC_QUESTION_SELECTORS = [
    '[data-testid="question-container-text"]',
    '[data-testid*="question-container-text"]',
    '[data-cy*="question-text"]',
    '[data-testid*="question-text"]',
    ".question-text-color",
    ".question-text",
    ".resizeable-text .text-container",
    ".question-title",
    '[data-testid*="question-container"]',
    '[data-cy*="question-container"]',
  ];

  const GENERIC_QUESTION_SELECTORS = ["p", "h1", "h2", "h3", "h4", '[class*="question"]'];

  const QUESTION_WORDS =
    /\b(what|which|when|where|who|whom|whose|why|how|is|are|was|were|do|does|did|can|could|will|would|shall|should|may|might|must|select|choose|pick|identify|determine|calculate|compute|find|solve|evaluate|explain|describe|define|list|name|state|true|false|correct|following|ile|jaki|jaka|jakie|który|która|które|kiedy|gdzie|dlaczego|jak|wybierz|zaznacz|wskaż|oblicz|podaj|które z|co to)\b/i;

  function normalize(text) {
    return String(text || "")
      .replace(/\u00a0/g, " ")
      .replace(/\r/g, "")
      .replace(/[ \t]+/g, " ")
      .replace(/\n{3,}/g, "\n\n")
      .trim();
  }

  function oneLine(text) {
    return normalize(text).replace(/\s*\n\s*/g, " ").replace(/\s{2,}/g, " ").trim();
  }

  function isVisible(el) {
    if (!el || !el.isConnected || el.nodeType !== 1) return false;
    if (el.hidden) return false;
    if (el.getAttribute("aria-hidden") === "true") return false;
    if (el.closest("[hidden], [aria-hidden='true']")) return false;
    try {
      const style = globalThis.getComputedStyle ? getComputedStyle(el) : null;
      if (style && (style.display === "none" || style.visibility === "hidden")) return false;
    } catch {
      // getComputedStyle może nie istnieć w jsdom — wtedy polegamy na pozostałych testach.
    }
    return true;
  }

  function textOf(el) {
    if (!el) return "";
    let text = "";
    try {
      if (typeof el.innerText === "string" && el.innerText.trim()) text = el.innerText;
    } catch {
      // ignorujemy
    }
    if (!text) text = el.textContent || "";
    return normalize(text);
  }

  function stripOptionPrefix(text) {
    const raw = oneLine(text);
    if (!raw) return "";
    const stripped = raw.replace(/^\(?([A-L]|\d{1,2})[).:\-\s]\s+/i, "").trim();
    return stripped.length >= 1 ? stripped : raw;
  }

  function optionTextOf(el) {
    const innerSelectors = [
      ".option-text-inner",
      ".text-container",
      '[data-testid*="option-text"]',
      '[data-cy*="option-text"]',
      ".option-text",
      ".choice-label",
      ".ui-icon-label",
      "p",
    ];
    for (const selector of innerSelectors) {
      const node = el.querySelector(selector);
      if (!node || !isVisible(node)) continue;
      const text = textOf(node);
      if (text) return stripOptionPrefix(text);
    }
    return stripOptionPrefix(textOf(el));
  }

  function numericOptionIndex(el) {
    for (const attr of ["data-cy", "data-testid"]) {
      const value = el.getAttribute?.(attr) || "";
      const match = value.match(/(\d+)\s*$/);
      if (match) return Number(match[1]);
    }
    return null;
  }

  function commonAncestor(elements) {
    if (!elements.length) return null;
    if (elements.length === 1) return elements[0];
    const paths = elements.map((el) => {
      const path = [];
      let current = el;
      while (current) {
        path.unshift(current);
        current = current.parentElement;
      }
      return path;
    });
    let ancestor = null;
    const min = Math.min(...paths.map((path) => path.length));
    for (let i = 0; i < min; i++) {
      const candidate = paths[0][i];
      if (paths.every((path) => path[i] === candidate)) ancestor = candidate;
      else break;
    }
    return ancestor;
  }

  function uniqueTargets(nodes) {
    const targets = [];
    for (const node of nodes) {
      if (!node || !isVisible(node)) continue;
      const clickable = node.closest?.('button, [role="option"], a') || node;
      if (!clickable || !isVisible(clickable)) continue;
      if (clickable === document.body || clickable === document.documentElement) continue;
      if (!targets.includes(clickable)) targets.push(clickable);
    }
    return targets.filter((target) => !targets.some((other) => other !== target && target.contains(other)));
  }

  function findOptions() {
    for (const selector of OPTION_SELECTORS) {
      let nodes;
      try {
        nodes = Array.from(document.querySelectorAll(selector));
      } catch {
        continue;
      }
      const targets = uniqueTargets(nodes);
      const options = [];
      const seen = new Set();
      for (const element of targets) {
        const text = optionTextOf(element);
        if (!text || text.length > 600) continue;
        const key = text.toLowerCase();
        if (seen.has(key)) continue;
        seen.add(key);
        const checked =
          element.getAttribute("aria-checked") === "true" ||
          element.classList.contains("is-selected") ||
          Boolean(element.querySelector("input:checked"));
        options.push({
          element,
          text,
          index: options.length,
          letter: String.fromCharCode(65 + options.length),
          checked,
          numeric: numericOptionIndex(element),
        });
      }

      if (options.length >= 2) {
        if (options.some((option) => option.numeric !== null)) {
          options.sort((a, b) => {
            if (a.numeric === null && b.numeric === null) return 0;
            if (a.numeric === null) return 1;
            if (b.numeric === null) return -1;
            return a.numeric - b.numeric;
          });
        }
        // Ignoruj wirtualne klawiatury znaków specjalnych (np. ä, ö, ü, ß, ń) przy polach tekstowych.
        if (options.every((option) => /^[äöüßąćęłńóśźżÄÖÜ]$/i.test(option.text.trim()))) {
          continue;
        }
        return options.map((option, index) => ({
          ...option,
          index,
          letter: String.fromCharCode(65 + index),
        }));
      }
    }
    return [];
  }

  function isQuestionish(text, optionTexts) {
    const clean = oneLine(text);
    if (clean.length < 3 || clean.length > 3_500) return false;
    const lower = clean.toLowerCase();
    if (optionTexts.has(lower)) return false;
    if (clean.endsWith("?")) return true;
    if (QUESTION_WORDS.test(clean)) return true;
    if (/^\d+[.)]\s+\S/.test(clean)) return true;
    return clean.length >= 25;
  }

  function cleanQuestion(text) {
    let clean = oneLine(text);
    clean = clean.replace(/^(Question|Pytanie)\s+\d+\s*(of|z|\/)\s*\d+\s*/i, "");
    clean = clean.replace(/^(Question|Pytanie)\s+\d+\s*[:\-–]\s*/i, "");
    clean = clean.replace(/^(\d+)[.)]\s+/, "");
    return clean.slice(0, 4_000).trim();
  }

  function optionSetOf(options) {
    const texts = new Set(options.map((option) => option.text.toLowerCase()));
    const elements = options.map((option) => option.element);
    return { texts, elements };
  }

  function candidateIsSeparate(el, options) {
    for (const option of options) {
      if (option.element === el || option.element.contains(el) || el.contains(option.element)) return false;
    }
    return true;
  }

  function queryAllWithShadow(root, selector) {
    const base = root || document;
    const results = [];
    const visited = new Set();
    function walk(node) {
      if (!node || visited.has(node)) return;
      visited.add(node);
      try {
        results.push(...node.querySelectorAll(selector));
      } catch {
        // ignore invalid selector
      }
      let all;
      try {
        all = node.querySelectorAll("*");
      } catch {
        return;
      }
      for (const el of all) {
        if (el.id === "wga-host") continue;
        if (el.shadowRoot) walk(el.shadowRoot);
      }
    }
    walk(base);
    return results;
  }

  function findBySelectors(selectors, options, root) {
    const { texts } = optionSetOf(options);
    for (const selector of selectors) {
      const nodes = queryAllWithShadow(root || document, selector);
      for (const el of nodes) {
        if (!isVisible(el)) continue;
        if (!candidateIsSeparate(el, options)) continue;
        const text = textOf(el);
        if (!isQuestionish(text, texts)) continue;
        return { element: el, text: cleanQuestion(text) };
      }
    }
    return null;
  }

  function findQuestionNear(options, input) {
    const anchors = options.length
      ? options.map((option) => option.element)
      : input
        ? [input]
        : [];

    if (!anchors.length) {
      // Bez opcji i bez pola tekstowego zostają tylko precyzyjne selektory pytań.
      return findBySelectors(SPECIFIC_QUESTION_SELECTORS, options, document);
    }

    const specific = findBySelectors(SPECIFIC_QUESTION_SELECTORS, options, document);
    if (specific) return specific;

    let root = commonAncestor(anchors);
    for (let depth = 0; root && root !== document.body && depth < 12; depth++) {
      const found = findBySelectors([...SPECIFIC_QUESTION_SELECTORS, ...GENERIC_QUESTION_SELECTORS], options, root);
      if (found) return found;
      root = root.parentElement;
    }

    // Dla pytań z luką w zdaniu (np. "Adam ist älter [input] Julian") szukamy kontenera
    // otaczającego pole tekstowe i zastępujemy <input> przez [___].
    if (!options.length && input) {
      let p = input.parentElement;
      for (let depth = 0; p && p !== document.body && depth < 8; depth++) {
        if (p.querySelector("input, textarea")) {
          let sentence = "";
          const walker = document.createTreeWalker(p, NodeFilter.SHOW_ELEMENT | NodeFilter.SHOW_TEXT);
          let node;
          while ((node = walker.nextNode())) {
            if (node.nodeType === 1 && (node.tagName === "INPUT" || node.tagName === "TEXTAREA")) {
              if (!sentence.endsWith("[___] ")) sentence += " [___] ";
            } else if (node.nodeType === 3) {
              const parentEl = node.parentElement;
              if (parentEl && (parentEl.tagName === "BUTTON" || parentEl.closest("#wga-host, button"))) continue;
              const t = node.textContent.replace(/\s+/g, " ").trim();
              if (t && !/^(slajd\s+\d+\/\d+|resetuj|prześlij|synchronizacja|\d+)$/i.test(t)) {
                sentence += (sentence && !sentence.endsWith(" ") ? " " : "") + t;
              }
            }
          }
          const cleanSentence = normalize(sentence);
          // Jeśli [___] jest tylko na samym końcu (brak tekstu po luce), nie dopisuj [___],
          // bo myli to model przy pytaniach typu "dużo, więcej, najwięcej".
          const parts = cleanSentence.split("[___]");
          const hasTextAfterBlank = parts.length >= 2 && parts.slice(1).join("").trim().length > 0;
          const finalSentence = hasTextAfterBlank ? cleanSentence : cleanSentence.replace(/\s*\[___\]\s*$/g, "").trim();
          if (finalSentence.replace(/\[___\]/g, "").trim().length >= 3) {
            return { element: p, text: finalSentence };
          }
        }
        p = p.parentElement;
      }
    }

    // Fallback: jeśli selektory nie złapały treści (np. pojedyncze słowo w karcie slajdu),
    // szukamy widocznego tekstu bezpośrednio nad pierwszą opcją w obrębie kontenera quizu.
    const firstAnchor = anchors[0];
    const firstRect = firstAnchor?.getBoundingClientRect?.();
    let fallbackRoot = commonAncestor(anchors);
    for (let depth = 0; fallbackRoot && fallbackRoot !== document.body && depth < 10; depth++) {
      const candidates = Array.from(
        fallbackRoot.querySelectorAll("p, h1, h2, h3, h4, span, div")
      );
      let best = null;
      let bestScore = -1;
      for (const el of candidates) {
        if (!isVisible(el)) continue;
        if (el.closest("#wga-host")) continue;
        if (anchors.some((a) => a === el || a.contains(el) || el.contains(a))) continue;
        if (el.querySelector("button, input, textarea, [role='button']")) continue;
        const text = normalize(el.innerText || el.textContent);
        if (!text || text.length > 600) continue;
        if (/^(slajd\s+\d+\/\d+|podnosić rękę|\d+\s*\/\s*\d+)$/i.test(text)) continue;
        const rect = el.getBoundingClientRect?.();
        if (!rect || rect.width === 0 || rect.height === 0) continue;
        if (firstRect && rect.bottom > firstRect.top + 12) continue;
        const fontSize = parseFloat(getComputedStyle(el).fontSize || "14") || 14;
        const score = fontSize * 10 + Math.min(text.length, 80);
        if (score > bestScore) {
          bestScore = score;
          best = { element: el, text };
        }
      }
      if (best) return best;
      fallbackRoot = fallbackRoot.parentElement;
    }

    return null;
  }

  function findTextInput(options) {
    if (options.length >= 2) return null;
    const roots = [];
    if (options.length) {
      let root = commonAncestor(options.map((option) => option.element));
      for (let depth = 0; root && root !== document.body && depth < 8; depth++) {
        roots.push(root);
        root = root.parentElement;
      }
    }
    roots.push(document);

    const selector =
      'textarea, input[type="text"], input[type="number"], input:not([type]), [contenteditable="true"], [contenteditable=""]';
    for (const root of roots) {
      let inputs;
      try {
        inputs = Array.from(root.querySelectorAll(selector));
      } catch {
        continue;
      }
      for (const input of inputs) {
        if (!isVisible(input)) continue;
        if (input.disabled || input.readOnly) continue;
        if (input.closest("#wga-host")) continue;
        const type = String(input.getAttribute("type") || "").toLowerCase();
        if (["search", "email", "password", "hidden", "file", "date", "time", "url", "tel"].includes(type)) continue;
        if (input.getAttribute("aria-label")?.toLowerCase().includes("search")) continue;
        if (input.getAttribute("placeholder")?.toLowerCase().includes("search")) continue;
        const rect = input.getBoundingClientRect?.();
        if (rect && rect.width === 0 && rect.height === 0 && document.documentElement.clientWidth > 0) continue;
        return input;
      }
    }
    return null;
  }

  function isMultiQuestion(question, options) {
    if (options.some((option) => option.element.querySelector('input[type="checkbox"]'))) return true;
    return /\b(select all|choose all|all that apply|select all that apply|zaznacz wszystkie|wybierz wszystkie|wskaż wszystkie|zaznacz poprawn\w* odpowiedzi)\b/i.test(
      question
    );
  }

  function fingerprintOf({ type, question, options }) {
    const raw = `${type}|${question}|${options.map((option) => option.text).join("|")}|${location.pathname}`;
    let hash = 0x811c9dc5;
    for (let i = 0; i < raw.length; i++) {
      hash ^= raw.charCodeAt(i);
      hash = Math.imul(hash, 0x01000193);
    }
    return `wga_${(hash >>> 0).toString(16)}`;
  }

  function detect() {
    try {
      const options = findOptions();
      const input = findTextInput(options);
      const questionData = findQuestionNear(options, input);
      const question = questionData?.text || "";

      if (!question && options.length < 2) {
        return {
          ok: false,
          reason: "not_found",
          message: "Nie znalazłem pytania na tej stronie. Otwórz aktywny quiz Wayground.",
        };
      }

      if (!question) {
        return {
          ok: false,
          reason: "no_question_text",
          message: "Znalazłem odpowiedzi, ale nie widzę treści pytania. Odśwież stronę lub zgłoś selektor.",
        };
      }

      const type = options.length >= 2 ? "choice" : input ? "text" : "open";
      const multi = type === "choice" ? isMultiQuestion(question, options) : false;
      const result = {
        ok: true,
        id: "q0",
        type,
        text: question,
        options: options.map((option) => ({
          index: option.index,
          letter: option.letter,
          text: option.text,
          checked: option.checked,
        })),
        multi,
        hasInput: Boolean(input),
        fingerprint: "",
        detectedAt: Date.now(),
      };
      result.fingerprint = fingerprintOf(result);
      return {
        ...result,
        container: questionData?.element || options[0]?.element || input?.parentElement || null,
        optionElements: options.map((option) => option.element),
        input,
      };
    } catch (err) {
      return {
        ok: false,
        reason: "error",
        message: `Błąd wykrywania pytania: ${err.message}`,
      };
    }
  }

  function extractBlankPattern(input) {
    if (!input) return "";
    const container =
      input.closest(".fib-box-selected, .fib-box-blank") ||
      input.parentElement?.parentElement?.parentElement;
    if (!container) return "";
    const inputs = Array.from(container.querySelectorAll("input"));
    if (inputs.length <= 1) return "";
    const lengths = [];
    let currentLen = 0;
    let prevRect = null;
    for (const inp of inputs) {
      const r = inp.getBoundingClientRect();
      if (prevRect && r.left - prevRect.right > 10) {
        if (currentLen > 0) lengths.push(currentLen);
        currentLen = 0;
      }
      currentLen++;
      prevRect = r;
    }
    if (currentLen > 0) lengths.push(currentLen);
    return `${lengths.length} słów/części o dokładnych długościach: ${lengths.join(", ")} liter (łącznie ${inputs.length})`;
  }

  function toPayload(detection) {
    if (!detection?.ok) return null;
    const pattern = extractBlankPattern(detection.input);
    const text = pattern ? `${detection.text}\n[Wymagany wzór odpowiedzi: ${pattern}]` : detection.text;
    return {
      id: detection.id,
      type: detection.type,
      text,
      options: detection.options?.map((option) => option.text) || [],
      multi: Boolean(detection.multi),
    };
  }

  globalThis.WaygroundAIDetector = {
    version: "0.1.0",
    detect,
    toPayload,
    // Eksport pomocniczy do testów; nie jest używany przez UI.
    _internals: {
      normalize,
      oneLine,
      isVisible,
      findOptions,
      findQuestionNear,
      findTextInput,
      fingerprintOf,
    },
  };
})();
