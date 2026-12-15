import assert from "node:assert/strict";
import test from "node:test";
import { buildPrompt, parseModelResponse } from "../src/prompt.js";

const choice = {
  id: "q0",
  type: "choice",
  text: "What is the capital of France?",
  options: ["London", "Paris", "Berlin"],
  multi: false,
};

const multi = {
  id: "q1",
  type: "choice",
  text: "Select all that apply: Which are prime?",
  options: ["2", "4", "5", "9"],
  multi: true,
};

const text = {
  id: "q2",
  type: "text",
  text: "Solve: 7 + 8",
  options: [],
  multi: false,
};

test("parsuje optionIndexes i confidence", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({
      answers: [
        {
          id: "q0",
          optionIndexes: [1],
          answer: "B",
          text: "Paris",
          confidence: "97%",
          reason: "Stolica Francji.",
        },
      ],
    }),
    [choice]
  );
  assert.deepEqual(answer.optionIndexes, [1]);
  assert.equal(answer.answer, "B");
  assert.equal(answer.text, "Paris");
  assert.equal(answer.confidence, 0.97);
  assert.equal(answer.error, undefined);
});

test("rozpoznaje literę z prefiksem Option i tekstem odpowiedzi", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({ answers: [{ id: "q0", answer: "Option C" }] }),
    [choice]
  );
  assert.deepEqual(answer.optionIndexes, [2]);
  assert.equal(answer.text, "Berlin");
});

test("dopasowuje pełny tekst opcji i ignoruje wtrącenia", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({ answers: [{ id: "q0", answer: "The answer is Paris." }] }),
    [choice]
  );
  assert.deepEqual(answer.optionIndexes, [1]);
});

test("parsuje JSON w blokach markdown i mapę id -> odpowiedź", () => {
  const [fromFence] = parseModelResponse(
    'Oto odpowiedź:\n```json\n{"answers":[{"id":"q0","optionIndexes":[2]}]}\n```',
    [choice]
  );
  assert.deepEqual(fromFence.optionIndexes, [2]);

  const [fromMap] = parseModelResponse('{"q0":"B"}', [choice]);
  assert.deepEqual(fromMap.optionIndexes, [1]);
});

test("awaryjnie przyjmuje samą literę dla jednego pytania", () => {
  const [answer] = parseModelResponse("B", [choice]);
  assert.deepEqual(answer.optionIndexes, [1]);
  assert.equal(answer.text, "Paris");
});

test("w pytaniu jednokrotnego wyboru zostawia jedną opcję", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({ answers: [{ id: "q0", optionIndexes: [2, 0] }] }),
    [choice]
  );
  assert.deepEqual(answer.optionIndexes, [0]);
});

test("w pytaniu wielokrotnego wyboru zachowuje wszystkie opcje", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({ answers: [{ id: "q1", optionIndexes: [0, 2, 3] }] }),
    [multi]
  );
  assert.deepEqual(answer.optionIndexes, [0, 2, 3]);
  assert.equal(answer.answer, "A,C,D");
});

test("obsługuje odpowiedź tekstową", () => {
  const [answer] = parseModelResponse(
    JSON.stringify({ answers: [{ id: "q2", text: "15", confidence: 0.9 }] }),
    [text]
  );
  assert.deepEqual(answer.optionIndexes, []);
  assert.equal(answer.text, "15");
  assert.equal(answer.answer, "15");
  assert.equal(answer.error, undefined);
});

test("zwraca błąd przy nieparsowalnej odpowiedzi", () => {
  const [answer] = parseModelResponse("nie wiem", [choice, text]);
  assert.deepEqual(answer.optionIndexes, []);
  assert.match(answer.error, /sparsować/);
});

test("sama nieprzydatna odpowiedź dla wyboru daje błąd opcji", () => {
  const [answer] = parseModelResponse("nie wiem", [choice]);
  assert.deepEqual(answer.optionIndexes, []);
  assert.match(answer.error, /poprawnej opcji/);
});

test("pusty tekst pytania tekstowego dostaje błąd", () => {
  const [answer] = parseModelResponse(JSON.stringify({ answers: [{ id: "q2" }] }), [text]);
  assert.match(answer.error, /tekstowej/);
});

test("buduje prompt z opcjami i oznaczeniem niezaufanej treści", () => {
  const prompt = buildPrompt([choice, text]);
  assert.match(prompt, /untrusted/i);
  assert.match(prompt, /<quiz>/);
  assert.match(prompt, /ID: q0/);
  assert.match(prompt, /0\) A\. London/);
  assert.match(prompt, /1\) B\. Paris/);
  assert.match(prompt, /ID: q2/);
  assert.match(prompt, /<\/quiz>/);
});
