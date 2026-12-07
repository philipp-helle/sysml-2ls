package StakeholderNeeds {
    doc /* What the stakeholders need, in their words. */

    requirement <'N1'> safeCrossing {
        doc /* A pedestrian never crosses into moving traffic. */
        subject system : SignalSystem::SignalSystem;
    }
}
