export function backfillDownloadSources(database) {
  const thunderstoreConditions = [
    `lower(COALESCE(task_name, '')) LIKE 'thunderstore%'`,
    `lower(COALESCE(download_url, '')) LIKE '%thunderstore.io/%'`
  ]
  if (database.tableExists('source_install_artifact')) {
    thunderstoreConditions.push(`EXISTS (
      SELECT 1 FROM source_install_artifact artifact
      WHERE lower(COALESCE(artifact.source, '')) = 'thunderstore'
        AND artifact.file_path = download_records.file_path
    )`)
  }
  if (database.tableExists('mods')) {
    thunderstoreConditions.push(`EXISTS (
      SELECT 1 FROM mods
      WHERE lower(COALESCE(mods.source, '')) = 'thunderstore'
        AND mods.archive_path = download_records.file_path
    )`)
  }
  database.run(`
    UPDATE download_records
    SET source_platform = 'thunderstore'
    WHERE COALESCE(source_platform, '') = ''
      AND (${thunderstoreConditions.join(' OR ')})
  `)
}
