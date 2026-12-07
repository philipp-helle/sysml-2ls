package CrossStreetScenarios {
    doc /* UC1's black-box scenarios, one path each. */
    private import ModelingMetadata::*;
    private import Signals::*;

    occurrence def <'UC1.S1'> WalkOnRequest {
        doc /* The pedestrian asks, the system clears the approach and shows the walk signal. */
        ref part pedestrian : Environment::Pedestrian {
            event occurrence asked;
            then event occurrence walkSeen;
        }
        ref part system : SignalSystem::SignalSystem {
            event occurrence requestReceived;
            then snapshot approachCleared;
            then event occurrence walkSent;
        }
        message request of RequestCrossing from pedestrian.asked to system.requestReceived;
        message walk of ShowWalk from system.walkSent to pedestrian.walkSeen;
    }

    #refinement dependency from WalkOnRequest to SystemUseCases::CrossStreet;
}
