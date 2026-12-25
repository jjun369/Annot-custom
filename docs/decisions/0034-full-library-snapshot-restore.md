# ADR 0034: Verified full-library recovery snapshots

Status: Accepted

## Context

The existing portable backup v2 is a merge-oriented archive. It exports the
Research records to JSON, excludes the live SQLite database and the original
PDFs in automatic snapshots, and remains compatible with v1 imports. A separate
manual recovery flow must preserve the complete Library, including Research,
Knowledge, Studio, annotations, and source files, without copying a live SQLite
WAL set or exposing device credentials.

## Decision

1. Keep the existing `annot-portable-backup` v1/v2 archive and import behavior
   unchanged. Full manual recovery uses its own versioned ZIP format and restore
   operation.
2. Generate a consistent `.annot/pagedock.sqlite` snapshot with SQLite
   `VACUUM INTO`; never archive the active database, WAL, or SHM files. Include
   ordinary Library files with portable forward-slash paths, including
   Knowledge and Studio JSON and Library preferences. Exclude automatic backup
   archives and device configuration/credentials outside the Library.
3. Include a manifest with every archived path, byte length, SHA-256 digest,
   creation time, and format version. Verify the completed archive before it is
   offered as a recovery snapshot.
4. Restore into an isolated temporary Library first. Reject unsafe paths,
   duplicate paths, unsupported format versions, excessive expanded sizes, and
   any file whose declared size or digest differs. Validate the restored
   SQLite database before showing it as ready.
5. Full restore requires an explicit user confirmation and a new empty Library
   destination. Keep a rollback copy of that destination until the replacement
   is complete; on any commit failure, return it to its original path. Never
   partially extract into the active Library. The user switches the configured
   Library path only after the restored folder is ready.
6. Full recovery ZIPs contain private Library content and are for offline
   recovery only. They are not AI upload exports. Source/API credentials,
   account tokens, and machine-specific paths remain outside the archive.

## Consequences

Portable v1/v2 imports and automatic backups continue working as before. Full
manual snapshots can move between Windows PCs and Library locations, while
device-local settings must be selected again on the destination PC.
