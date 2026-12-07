package SystemInterfaces {
    doc /* The ports of the signal system's boundary. */
    private import Signals::*;

    port def CrossingPort {
        doc /* Where the pedestrian meets the system: requests in, walk signals out. */
        in item request : RequestCrossing;
        out item walk : ShowWalk;
    }
}
