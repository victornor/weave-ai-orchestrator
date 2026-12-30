## MODIFIED Requirements

### Requirement: The existing archive sweep is unchanged

The run-log and `archive/` pruning SHALL keep their current behaviour except that `archive/` pruning
also honours `defaults.workerArchiveMaxCount` for count-based retention and never prunes an entry
that still contains a `work/` checkout or belongs to a non-finished agent (see
`worker-disk-reclamation`). Run-log retention configuration and behaviour SHALL remain unchanged,
and archive pruning SHALL still run in the same pass.

#### Scenario: Archive pruning still happens

- **WHEN** a worker archive is older than `workerArchiveDays` and is not protected
- **THEN** it is deleted exactly as before, whether or not any home was reclaimed

#### Scenario: Archive count cap prunes the backlog

- **WHEN** `archive/workers` holds more entries than `workerArchiveMaxCount` and the extra entries are past the age cutoff
- **THEN** the extra entries are pruned and the newest entries are kept

#### Scenario: Protected archive entry is kept

- **WHEN** an archive entry contains `work/` or belongs to an agent that is not finished
- **THEN** the sweep leaves it in place and reports it
