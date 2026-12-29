## ADDED Requirements

### Requirement: A review mark reports the bound head and aligns the card with it

When the conductor marks an open `merge_approval` looked at or with concerns, the daemon SHALL resolve
the head the card will actually land, record it on the decision as the reviewed head, and include that
head in the review result alongside the decision. When the resolved head differs from the head named in
the card's stored merge binding and context, the daemon SHALL update the open card's context and
merge-binding head to the resolved head in the same review write so the card names the head that is
actually bound. It SHALL preserve the verified URL, branch, base and merge method. The review result
SHALL report the recorded head and whether the card binding was refreshed.

When no head can be resolved the mark SHALL still succeed, record no head, leave any card binding
unchanged, and report the head as null. Plan and action approvals SHALL NOT gain or change a head.

#### Scenario: Review after the pull request moved names the new head

- **WHEN** a merge card was raised for head `sha1`, the live pull request head is now `sha2`, and the conductor marks the card looked at
- **THEN** the decision records `sha2` as the reviewed head, the card context and stored merge-binding head name `sha2`, and the review response reports `sha2` and that the binding was refreshed

#### Scenario: Card already names the reviewed head

- **WHEN** the live pull request head equals the card's stored binding head and the conductor marks the card looked at
- **THEN** the review response reports that head and says the binding was unchanged

#### Scenario: Unresolvable head still permits a mark

- **WHEN** the conductor marks a merge card looked at while no delivery head can be resolved
- **THEN** the mark succeeds, the recorded review head is null, the card binding is unchanged, and the response reports a null head

#### Scenario: Plan and action cards carry no head

- **WHEN** the conductor marks a plan or action approval looked at or with concerns
- **THEN** the review result reports no bound head and the decision gains no merge binding
