package CrossStreetAnalysis {
    doc /* UC1's context: the pedestrian and the signal system, connected by flows in place of the crossing interface. */

    part def CrossStreetContext {
        doc /* The modelled environment of the crossing. */
        part pedestrian : Environment::Pedestrian;
        part system : SignalSystem::SignalSystem;

        flow from pedestrian.signals to system.pedestrian;
        flow from system.pedestrian to pedestrian.signals;
    }
}
