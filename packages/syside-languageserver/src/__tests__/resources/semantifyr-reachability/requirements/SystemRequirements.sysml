package SystemRequirements {
    doc /* The system requirements, each with the signal system as subject. */
    private import RequirementDerivation::*;

    requirement <'R1'> walkOnlyWhileAllRed {
        doc /* The walk signal is shown only while every approach is red. */
        subject system : SignalSystem::SignalSystem;
        require constraint {
            mustAlways(not system.walkShown or system.allRed)
        }
    }

    requirement <'R2'> walkEventuallyShown {
        doc /* A pedestrian who asks to cross is eventually shown the walk signal. */
        subject system : SignalSystem::SignalSystem;
        require constraint {
            eventually(system.walkShown)
        }
    }

    #derivation connection {
        end #original ::> StakeholderNeeds::safeCrossing;
        end #derive ::> walkOnlyWhileAllRed;
    }
}
