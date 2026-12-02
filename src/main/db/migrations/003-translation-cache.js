import {
  buildAiTranslationCacheKey,
  LOCAL_AI_TRANSLATION_CACHE_MODEL_KEY
} from '../../../shared/translation/ai-translation-config.js'

const LOCAL_AI_TRANSLATION_CACHE_BASE_URL = 'local://offline'

export function migrateLocalAiTranslationCacheToStableKey(dbInstance) {
  const legacyRows = dbInstance.all(
    `
        SELECT cache_key AS cacheKey, source, scene, item_kind AS itemKind,
               target_language AS targetLanguage, prompt_hash AS promptHash, text_hash AS textHash,
               translated_text AS translatedText, shared_uploaded_at AS sharedUploadedAt, updated_at AS updatedAt
        FROM ai_translation_cache
        WHERE provider_type = 'local'
          AND model != ?
      `,
    [LOCAL_AI_TRANSLATION_CACHE_MODEL_KEY]
  )

  if (!legacyRows.length) {
    return 0
  }

  let migratedCount = 0

  dbInstance.transaction(() => {
    legacyRows.forEach((row) => {
      const nextCacheKey = buildAiTranslationCacheKey({
        providerType: 'local',
        baseURL: LOCAL_AI_TRANSLATION_CACHE_BASE_URL,
        model: LOCAL_AI_TRANSLATION_CACHE_MODEL_KEY,
        targetLanguage: row.targetLanguage,
        source: row.source,
        scene: row.scene,
        kind: row.itemKind,
        promptHash: row.promptHash,
        textHash: row.textHash
      })

      if (!nextCacheKey || nextCacheKey === row.cacheKey) {
        return
      }

      const targetRow = dbInstance.get(
        `
          SELECT id, translated_text, updated_at, shared_uploaded_at
          FROM ai_translation_cache
          WHERE cache_key = ?
          LIMIT 1
        `,
        [nextCacheKey]
      )

      if (targetRow) {
        dbInstance.run(
          `
            UPDATE ai_translation_cache
            SET translated_text = CASE
                  WHEN translated_text = '' OR COALESCE(updated_at, '') < ? THEN ?
                  ELSE translated_text
                END,
                shared_uploaded_at = CASE
                  WHEN (shared_uploaded_at IS NULL OR shared_uploaded_at = '') AND ? != ''
                    THEN ?
                  ELSE shared_uploaded_at
                END,
                updated_at = CASE
                  WHEN COALESCE(updated_at, '') < ? THEN ?
                  ELSE updated_at
                END
            WHERE cache_key = ?
          `,
          [
            row.updatedAt,
            row.translatedText,
            row.sharedUploadedAt,
            row.sharedUploadedAt,
            row.updatedAt,
            row.updatedAt,
            nextCacheKey
          ]
        )
      } else {
        dbInstance.run(
          `
            UPDATE ai_translation_cache
            SET cache_key = ?,
                provider_type = 'local',
                base_url = ?,
                model = ?
            WHERE cache_key = ?
          `,
          [
            nextCacheKey,
            LOCAL_AI_TRANSLATION_CACHE_BASE_URL,
            LOCAL_AI_TRANSLATION_CACHE_MODEL_KEY,
            row.cacheKey
          ]
        )
      }
      dbInstance.run(
        'UPDATE OR IGNORE ai_translation_cache_scope SET cache_key = ? WHERE cache_key = ?',
        [nextCacheKey, row.cacheKey]
      )
      dbInstance.run('DELETE FROM ai_translation_cache_scope WHERE cache_key = ?', [row.cacheKey])

      if (targetRow)
        dbInstance.run('DELETE FROM ai_translation_cache WHERE cache_key = ?', [row.cacheKey])
      migratedCount += 1
    })
  })

  return migratedCount
}
