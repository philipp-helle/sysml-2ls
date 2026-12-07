package SignalSystem {
    doc /* The system's black box, subject of every system requirement; it carries its use case's behaviour, since a block cannot specialize it yet. */
    private import ScalarValues::Boolean;
    private import SI::s;
    private import Signals::*;
    private import SystemInterfaces::*;

    part def SignalSystem {
        doc /* The crossing's signals and their controller. */
        port pedestrian : CrossingPort;
        attribute walkShown : Boolean := false;
        attribute allRed : Boolean := false;

        exhibit state behaviour {
            entry; then servingTraffic;

            state servingTraffic;
            transition onRequestCrossing first servingTraffic
                accept RequestCrossing via pedestrian
                if not allRed
                do assign allRed := true
                then clearingApproach;

            state clearingApproach;
            transition afterClearance first clearingApproach
                accept after 3 [s]
                do action {
                    assign walkShown := true;
                    send new ShowWalk() via pedestrian;
                }
                then servingPedestrians;

            state servingPedestrians;
            transition afterCrossingTime first servingPedestrians
                accept after 5 [s]
                do action {
                    assign walkShown := false;
                    assign allRed := false;
                }
                then servingTraffic;
        }

        satisfy SystemRequirements::walkOnlyWhileAllRed;
        satisfy SystemRequirements::walkEventuallyShown;
    }
}
