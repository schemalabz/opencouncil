"use client"

import { Button } from "@/components/ui/button"
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card"
import { Table, TableBody, TableCell, TableHead, TableHeader, TableRow } from "@/components/ui/table"
import { Dialog, DialogClose, DialogContent, DialogDescription, DialogFooter, DialogHeader, DialogTitle } from "@/components/ui/dialog"
import { Input } from "@/components/ui/input"
import { Pagination } from "@/components/ui/pagination"
import { Select, SelectContent, SelectItem, SelectTrigger, SelectValue } from "@/components/ui/select"
import { PlusIcon, Search } from "lucide-react"
import { useState, useEffect, useMemo, useRef } from "react"
import { UserDialog } from "@/components/admin/users/user-dialog"
import { toast } from "@/hooks/use-toast"
import { UserStats } from "@/components/admin/users/user-stats"
import { AnalyticsDashboard } from "@/components/admin/users/analytics-dashboard"
import { SeedUsersDialog } from "@/components/admin/users/seed-users-dialog"
import { ExpandableUserRow } from "@/components/admin/users/expandable-user-row"
import { IS_DEV } from '@/lib/utils'
import { UserWithRelations } from "@/lib/db/users"
import { clampPage, pageSlice, totalPagesOf } from '@/lib/zod-schemas/listQuery'

const PAGE_SIZE = 20

export default function UsersPage() {
    const [users, setUsers] = useState<UserWithRelations[]>([])
    const [dialogOpen, setDialogOpen] = useState(false)
    const [selectedUser, setSelectedUser] = useState<UserWithRelations | undefined>()
    const [userToDelete, setUserToDelete] = useState<UserWithRelations | null>(null)
    const [loading, setLoading] = useState(true)
    const [deleting, setDeleting] = useState(false)
    const [resendingInvite, setResendingInvite] = useState<string | null>(null)
    const [searchQuery, setSearchQuery] = useState("")
    const [petitionCityId, setPetitionCityId] = useState("all")
    const [notificationCityId, setNotificationCityId] = useState("all")
    const [cityUsers, setCityUsers] = useState<UserWithRelations[]>([])
    const [cityUsersKey, setCityUsersKey] = useState("")
    const cityFetchSeq = useRef(0)
    const [page, setPage] = useState(1)

    // Calculate enhanced stats
    const totalUsers = users.length
    const onboardedUsers = users.filter(user => user.onboarded).length
    const contactableUsers = users.filter(user => user.allowProductUpdates).length
    const usersWithNotifications = users.filter(user => user.notificationPreferences.length > 0).length
    const usersWithPetitions = users.filter(user => user.petitions.length > 0).length
    
    // Calculate new users this week and month
    const weekAgo = new Date()
    weekAgo.setDate(weekAgo.getDate() - 7)
    const monthAgo = new Date()
    monthAgo.setMonth(monthAgo.getMonth() - 1)
    
    const newUsersThisWeek = users.filter(user => new Date(user.createdAt) >= weekAgo).length
    const newUsersThisMonth = users.filter(user => new Date(user.createdAt) >= monthAgo).length

    // The stats and the Cities card read every user. The table reads the
    // city filtered list when a city filter stands, and the search then
    // narrows that list, so both conditions hold at once.
    const hasCityFilter = petitionCityId !== "all" || notificationCityId !== "all"
    // The key is the query string the rows were fetched with. Rows render
    // only under the filters that produced them, so a pending or failed
    // fetch shows the empty state instead of the previous city rows.
    const currentCityKey = [
        petitionCityId !== "all" ? `petitionCityId=${petitionCityId}` : null,
        notificationCityId !== "all" ? `notificationCityId=${notificationCityId}` : null,
    ].filter(Boolean).join("&")
    const listedUsers = hasCityFilter && cityUsersKey === currentCityKey ? cityUsers : hasCityFilter ? [] : users
    const petitionCities = useMemo(() => {
        const byId = new Map<string, { id: string; name: string }>()
        users.forEach(user => user.petitions.forEach(petition => byId.set(petition.city.id, { id: petition.city.id, name: petition.city.name })))
        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
    }, [users])
    const notificationCities = useMemo(() => {
        const byId = new Map<string, { id: string; name: string }>()
        users.forEach(user => user.notificationPreferences.forEach(preference => byId.set(preference.city.id, { id: preference.city.id, name: preference.city.name })))
        return [...byId.values()].sort((a, b) => a.name.localeCompare(b.name))
    }, [users])

    // Search + client-side pagination for the users table
    const query = searchQuery.trim().toLowerCase()
    const filteredUsers = query
        ? listedUsers.filter(user =>
            user.name?.toLowerCase().includes(query) ||
            user.email.toLowerCase().includes(query))
        : listedUsers
    const totalPages = totalPagesOf(filteredUsers.length, PAGE_SIZE)
    // Clamp instead of resetting via effect so deletions and narrowing
    // searches can't leave us on a page that no longer exists.
    const currentPage = clampPage(page, filteredUsers.length, PAGE_SIZE)
    const pagedUsers = pageSlice(filteredUsers, currentPage, PAGE_SIZE)

    function cityFilterQuery() {
        const params = new URLSearchParams()
        if (petitionCityId !== "all") params.set("petitionCityId", petitionCityId)
        if (notificationCityId !== "all") params.set("notificationCityId", notificationCityId)
        return params.toString()
    }

    // One guard for every city fetch. Callers take the next sequence number
    // when their intent starts (a filter change, or a refresh), so a fetch
    // that finishes after a newer intent drops its result instead of
    // writing over the newer rows, and a superseded failure stays silent.
    async function fetchCityUsers(query: string, seq: number) {
        const response = await fetch(`/api/admin/users?${query}`)
        if (seq !== cityFetchSeq.current) return
        if (!response.ok) throw new Error("Failed to fetch users")
        const data = await response.json()
        if (seq !== cityFetchSeq.current) return
        setCityUsersKey(query)
        setCityUsers(data)
    }

    async function refreshUsers() {
        const citySeq = ++cityFetchSeq.current
        const cityQuery = cityFilterQuery()
        try {
            const response = await fetch("/api/admin/users")
            if (!response.ok) throw new Error("Failed to fetch users")
            const data = await response.json()
            setUsers(data)
            if (hasCityFilter) {
                await fetchCityUsers(cityQuery, citySeq)
            }
        } catch (error) {
            console.error("Failed to fetch users:", error)
            toast({
                title: "Error",
                description: "Failed to fetch users",
                variant: "destructive",
            })
        } finally {
            setLoading(false)
        }
    }

    useEffect(() => {
        refreshUsers()
    }, [])

    useEffect(() => {
        if (!hasCityFilter) return
        let ignore = false
        const seq = ++cityFetchSeq.current
        fetchCityUsers(cityFilterQuery(), seq)
            .catch((error) => {
                if (ignore) return
                console.error("Failed to fetch users:", error)
                toast({
                    title: "Error",
                    description: "Failed to fetch users",
                    variant: "destructive",
                })
            })
        return () => { ignore = true }
    }, [petitionCityId, notificationCityId])

    function onCreateUser() {
        setSelectedUser(undefined)
        setDialogOpen(true)
    }

    function onEditUser(user: UserWithRelations) {
        setSelectedUser(user)
        setDialogOpen(true)
    }

    function onDeleteUser(user: UserWithRelations) {
        setUserToDelete(user)
    }

    async function handleConfirmDelete() {
        if (!userToDelete) return
        setDeleting(true)

        try {
            const response = await fetch(`/api/admin/users/${userToDelete.id}`, {
                method: 'DELETE',
            })

            if (!response.ok) {
                const errorData = await response.json().catch(() => null)
                throw new Error(errorData?.error || 'Failed to delete user')
            }

            toast({
                title: "Success",
                description: `User "${userToDelete.name || userToDelete.email}" has been deleted.`,
            })

            setDialogOpen(false) // Close the edit dialog
            refreshUsers()
        } catch (error) {
            console.error("Failed to delete user:", error)
            toast({
                title: "Error",
                description: error instanceof Error ? error.message : "An unknown error occurred.",
                variant: "destructive",
            })
        } finally {
            setDeleting(false)
            setUserToDelete(null)
        }
    }

    async function onResendInvite(userId: string) {
        setResendingInvite(userId)
        try {
            const response = await fetch(`/api/admin/users/${userId}/resend-invite`, {
                method: "POST",
            })

            if (!response.ok) throw new Error("Failed to resend invite")

            toast({
                title: "Success",
                description: "Invite resent successfully",
            })
        } catch (error) {
            console.error("Failed to resend invite:", error)
            toast({
                title: "Error",
                description: "Failed to resend invite",
                variant: "destructive",
            })
        } finally {
            setResendingInvite(null)
        }
    }

    if (loading) {
        return (
            <div className="p-6">
                <div className="flex justify-between items-center mb-6">
                    <h1 className="text-2xl font-bold">User Management</h1>
                </div>
                <Card>
                    <CardContent className="p-6">
                        Loading...
                    </CardContent>
                </Card>
            </div>
        )
    }

    return (
        <div className="p-6 space-y-6">
            {/* Page Header */}
            <div className="flex justify-between items-center">
                <h1 className="text-2xl font-bold">User Management</h1>
                <div className="flex gap-2">
                    {IS_DEV && <SeedUsersDialog onUsersCreated={refreshUsers} />}
                    <Button onClick={onCreateUser}>
                        <PlusIcon className="mr-2 h-4 w-4" />
                        Create User
                    </Button>
                </div>
            </div>

            {/* Analytics Dashboard */}
            <AnalyticsDashboard users={users} />

            {/* Enhanced User Stats */}
            <UserStats
                totalUsers={totalUsers}
                onboardedUsers={onboardedUsers}
                contactableUsers={contactableUsers}
                usersWithNotifications={usersWithNotifications}
                usersWithPetitions={usersWithPetitions}
                newUsersThisWeek={newUsersThisWeek}
                newUsersThisMonth={newUsersThisMonth}
            />

            {/* Enhanced Users Table with Expandable Rows */}
            <Card>
                <CardHeader>
                    <div className="flex items-center justify-between gap-4 flex-wrap">
                        <CardTitle>Users ({filteredUsers.length})</CardTitle>
                        <div className="relative w-full sm:w-72">
                            <Search className="absolute left-2.5 top-1/2 -translate-y-1/2 h-4 w-4 text-muted-foreground" />
                            <Input
                                placeholder="Search by name or email"
                                value={searchQuery}
                                onChange={(e) => {
                                    setSearchQuery(e.target.value)
                                    setPage(1)
                                }}
                                className="pl-8"
                            />
                        </div>
                    </div>
                    <div className="flex flex-wrap gap-2 pt-4">
                        <Select value={petitionCityId} onValueChange={(value) => { setPetitionCityId(value); setPage(1) }}>
                            <SelectTrigger className="w-full sm:w-56" aria-label="Petition city">
                                <SelectValue placeholder="Petition city" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All petition cities</SelectItem>
                                {petitionCities.map((city) => (
                                    <SelectItem key={city.id} value={city.id}>{city.name}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                        <Select value={notificationCityId} onValueChange={(value) => { setNotificationCityId(value); setPage(1) }}>
                            <SelectTrigger className="w-full sm:w-56" aria-label="Notification city">
                                <SelectValue placeholder="Notification city" />
                            </SelectTrigger>
                            <SelectContent>
                                <SelectItem value="all">All notification cities</SelectItem>
                                {notificationCities.map((city) => (
                                    <SelectItem key={city.id} value={city.id}>{city.name}</SelectItem>
                                ))}
                            </SelectContent>
                        </Select>
                    </div>
                </CardHeader>
                <CardContent>
                    <Table>
                        <TableHeader>
                            <TableRow>
                                <TableHead className="w-12"></TableHead>
                                <TableHead>User</TableHead>
                                <TableHead>Status</TableHead>
                                <TableHead>Contact</TableHead>
                                <TableHead>Activity</TableHead>
                                <TableHead>Registered</TableHead>
                                <TableHead>Actions</TableHead>
                            </TableRow>
                        </TableHeader>
                        <TableBody>
                            {pagedUsers.length === 0 ? (
                                <TableRow>
                                    <TableCell colSpan={7} className="text-center text-muted-foreground py-8">
                                        {query ? "No users match your search." : hasCityFilter ? "No users match the city filters." : "No users yet."}
                                    </TableCell>
                                </TableRow>
                            ) : (
                                pagedUsers.map((user) => (
                                    <ExpandableUserRow
                                        key={user.id}
                                        user={user}
                                        onEdit={onEditUser}
                                        onResendInvite={onResendInvite}
                                        resendingInvite={resendingInvite}
                                    />
                                ))
                            )}
                        </TableBody>
                    </Table>
                    <Pagination
                        page={currentPage}
                        totalPages={totalPages}
                        onPageChange={setPage}
                    />
                </CardContent>
            </Card>

            <UserDialog
                open={dialogOpen}
                onOpenChange={(open) => {
                    setDialogOpen(open)
                    if (!open) {
                        refreshUsers()
                    }
                }}
                user={selectedUser}
                onDelete={onDeleteUser}
            />

            <Dialog open={!!userToDelete} onOpenChange={() => setUserToDelete(null)}>
                <DialogContent>
                    <DialogHeader>
                        <DialogTitle>Are you absolutely sure?</DialogTitle>
                        <DialogDescription>
                            This action cannot be undone. This will permanently delete the user account
                            for <span className="font-semibold">{userToDelete?.name || userToDelete?.email}</span>.
                        </DialogDescription>
                    </DialogHeader>
                    <DialogFooter>
                        <DialogClose asChild>
                            <Button variant="outline" disabled={deleting}>Cancel</Button>
                        </DialogClose>
                        <Button onClick={handleConfirmDelete} disabled={deleting}>
                            {deleting ? 'Deleting...' : 'Yes, delete user'}
                        </Button>
                    </DialogFooter>
                </DialogContent>
            </Dialog>
        </div>
    )
} 