// 返回语义键，调用方在展示时按当前语言翻译。
export function resolveJsonErrorMessageKey(message = '') {
  const sourceMessage = String(message || '').trim()
  if (!sourceMessage) {
    return 'ui.jSONSyntaxError'
  }

  if (/Expected double-quoted property name in JSON/i.test(sourceMessage)) {
    return 'ui.objectPropertyNamesMustUseDoubleQuotes'
  }
  if (/Expected ',' or '}' after property value in JSON/i.test(sourceMessage)) {
    return 'ui.aCommaOrClosingBraceIsMissingAfterAnObject'
  }
  if (/Expected ',' or '\]' after array element in JSON/i.test(sourceMessage)) {
    return 'ui.aCommaOrClosingBracketIsMissingAfterAnArray'
  }
  if (/Expected ':' after property name in JSON/i.test(sourceMessage)) {
    return 'ui.aColonIsMissingAfterAnObjectPropertyName'
  }
  if (/Unexpected end of JSON input/i.test(sourceMessage)) {
    return 'ui.jSONInputIsIncomplete'
  }
  if (/Unexpected non-whitespace character after JSON/i.test(sourceMessage)) {
    return 'ui.extraContentAfterTheEndOfJSON'
  }
  if (/No number after minus sign in JSON/i.test(sourceMessage)) {
    return 'ui.aDigitIsMissingAfterTheMinusSign'
  }
  if (/Unterminated string in JSON/i.test(sourceMessage)) {
    return 'ui.aClosingQuoteIsMissingFromAString'
  }
  if (/Bad control character in string literal in JSON/i.test(sourceMessage)) {
    return 'ui.aStringContainsAnInvalidControlCharacter'
  }
  if (/Bad escaped character in JSON/i.test(sourceMessage)) {
    return 'ui.invalidEscapeCharacter'
  }
  if (/Bad Unicode escape in JSON/i.test(sourceMessage)) {
    return 'ui.invalidUnicodeEscape'
  }
  if (/Unexpected token/i.test(sourceMessage)) {
    return 'ui.aCharacterIsNotValidJSONSyntax'
  }

  return 'ui.jSONSyntaxError'
}
