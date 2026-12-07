package SystemUseCases {
    doc /* The system's use cases in rank order. */

    use case def <'UC1'> CrossStreet {
        doc /* A pedestrian asks to cross, the approach is cleared, and the pedestrian is shown the walk signal. */
        subject system : SignalSystem::SignalSystem;
        actor pedestrian : Environment::Pedestrian;
        objective {
            doc /* The pedestrian crosses safely and is not left waiting. */
            require SystemRequirements::walkOnlyWhileAllRed;
            require SystemRequirements::walkEventuallyShown;
        }
    }
}
