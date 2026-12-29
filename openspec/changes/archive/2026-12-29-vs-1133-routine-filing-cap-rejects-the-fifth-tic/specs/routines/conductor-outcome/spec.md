## MODIFIED Requirements

### Requirement: Fan-out from a fire is capped

A routine SHALL carry a maximum number of tickets it may originate from a single fire (`maxTicketsPerFire`). For `report` the default SHALL be 0. For `file_work` the default SHALL be 3. The stored value SHALL NOT exceed 8; a higher value SHALL be rejected as `validation`.

When the conductor files a ticket from a `file_work` fire, that ticket SHALL record `origin_kind` `routine` and an origin fingerprint that includes the routine's id, whatever `originKind` or `originFingerprint` the caller supplied. Only tickets originated by the current fire SHALL count toward that fire's cap; open tickets originated by earlier fires of the same routine SHALL NOT count. When a further ticket from the same fire would exceed `maxTicketsPerFire`, creation SHALL be rejected, and the error SHALL report the configured limit, how many tickets this fire has filed, and how many remain.

#### Scenario: Report default cap is zero

- **WHEN** a `report` routine is created without a fan-out cap
- **THEN** `maxTicketsPerFire` is 0

#### Scenario: File-work default cap is three

- **WHEN** a `file_work` routine is created without a fan-out cap
- **THEN** `maxTicketsPerFire` is 3

#### Scenario: A cap above eight is refused

- **WHEN** a routine is created with `maxTicketsPerFire` 9
- **THEN** the request is rejected with `validation` and no routine is stored

#### Scenario: A fourth ticket from a fire of cap 3 is refused

- **WHEN** a `file_work` routine with `maxTicketsPerFire` 3 has already originated three tickets from the current fire
- **AND** the conductor tries to file a fourth from that fire
- **THEN** ticket creation is rejected
- **AND** the rejection reports the limit 3, three filed, and 0 remaining
- **AND** the fourth ticket is not stored

#### Scenario: Configured caps of 1, 4, 5 and 8 are honoured

- **WHEN** a `file_work` fire has `maxTicketsPerFire` set to 1, 4, 5 or 8
- **THEN** the fire may file exactly that many tickets and the next filing is rejected

#### Scenario: Open tickets from earlier fires do not consume this fire's cap

- **WHEN** earlier fires of a routine left four open tickets still originated by that routine
- **AND** a new fire of that routine has `maxTicketsPerFire: 8`
- **THEN** the new fire may file eight tickets, including its fifth, before the ninth is rejected

#### Scenario: Omitted maxTicketsPerFire uses the file_work default

- **WHEN** a `file_work` fire carries no `maxTicketsPerFire`
- **THEN** the fire may file three tickets and the fourth is rejected

#### Scenario: A caller-supplied origin cannot evade the cap

- **WHEN** the conductor files from a `file_work` fire with a custom `originKind` or an `originFingerprint` outside the routine's prefix
- **THEN** the stored ticket carries `origin_kind` `routine` and a fingerprint under that routine's prefix
- **AND** it counts toward the fire's cap

#### Scenario: Rejection reports the real remaining budget

- **WHEN** a filing from a `file_work` fire would exceed its cap
- **THEN** the error names the configured limit and the remaining count (0) rather than only the limit
