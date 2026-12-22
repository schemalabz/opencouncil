import { Users, Bell, FileText, Target, TrendingUp, Calendar } from "lucide-react"
import { StatsCard, StatsCardItem } from "@/components/ui/stats-card"

interface UserStatsProps {
    totalUsers: number
    onboardedUsers: number
    contactableUsers: number
    usersWithNotifications?: number
    usersWithPetitions?: number
    newUsersThisWeek?: number
    newUsersThisMonth?: number
}

export function UserStats({ 
    totalUsers, 
    onboardedUsers, 
    contactableUsers,
    usersWithNotifications = 0,
    usersWithPetitions = 0,
    newUsersThisWeek = 0,
    newUsersThisMonth = 0
}: UserStatsProps) {
    const statsItems: StatsCardItem[] = [
        {
            title: "Total users",
            value: totalUsers,
            icon: <Users className="h-4 w-4" />,
            description: "Registered users",
        },
        {
            title: "Onboarded",
            value: onboardedUsers,
            percent: totalUsers > 0 ? parseFloat(((onboardedUsers / totalUsers) * 100).toFixed(1)) : 0,
            icon: <Target className="h-4 w-4" />,
            description: "of all users",
        },
        {
            title: "Contactable",
            value: contactableUsers,
            percent: totalUsers > 0 ? parseFloat(((contactableUsers / totalUsers) * 100).toFixed(1)) : 0,
            icon: <TrendingUp className="h-4 w-4" />,
            description: "of all users",
        },
        {
            title: "With notifications",
            value: usersWithNotifications,
            percent: totalUsers > 0 ? parseFloat(((usersWithNotifications / totalUsers) * 100).toFixed(1)) : 0,
            icon: <Bell className="h-4 w-4" />,
            description: "of all users",
        },
        {
            title: "With petitions",
            value: usersWithPetitions,
            percent: totalUsers > 0 ? parseFloat(((usersWithPetitions / totalUsers) * 100).toFixed(1)) : 0,
            icon: <FileText className="h-4 w-4" />,
            description: "of all users",
        },
        {
            title: "New this week",
            value: newUsersThisWeek,
            percent: newUsersThisMonth > 0 ? parseFloat(((newUsersThisWeek / newUsersThisMonth) * 100).toFixed(1)) : 0,
            icon: <Calendar className="h-4 w-4" />,
            description: "of this month's new users",
        },
    ];

    return <StatsCard items={statsItems} columns={6} />;
} 