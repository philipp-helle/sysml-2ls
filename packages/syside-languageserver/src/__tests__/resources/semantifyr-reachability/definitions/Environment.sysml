package Environment {
    doc /* The actors around the signal system, with their behaviour. */
    private import ScalarValues::Real;
    private import Signals::*;
    private import SystemInterfaces::*;

    part def Pedestrian {
        doc /* Asks to cross once and waits for the walk signal. */
        port signals : ~CrossingPort;
        attribute patience : Real;

        exhibit state protocol {
            entry action askToCross {
                send new RequestCrossing() via signals;
            } then waitingForWalk;

            state waitingForWalk;
            transition onShowWalk first waitingForWalk accept ShowWalk via signals then crossing;

            state crossing;
        }
    }
}
