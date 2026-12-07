package CrossStreetVerification {
    doc /* UC1's checks of the black box under a free environment. */

    verification def CheckWalkOnlyWhileAllRed {
        doc /* R1 on the black box. */
        subject system : SignalSystem::SignalSystem;
        objective {
            verify SystemRequirements::walkOnlyWhileAllRed;
        }
    }

    verification def CheckWalkEventuallyShown {
        doc /* R2 on the black box. */
        subject system : SignalSystem::SignalSystem;
        objective {
            verify SystemRequirements::walkEventuallyShown;
        }
    }
}
