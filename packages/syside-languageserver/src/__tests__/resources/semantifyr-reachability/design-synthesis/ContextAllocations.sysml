package ContextAllocations {
    doc /* Which part of the context carries each black-box element. */

    part context : CrossStreetAnalysis::CrossStreetContext;
    part blackBox : SignalSystem::SignalSystem;

    allocate blackBox to context.system;
}
